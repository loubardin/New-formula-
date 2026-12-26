/* Onglet Pronos : uniquement ce que la course a mesuré.
   - % de victoire (js/predict.js) : simulation de la fin de course à partir des mesures de la course ; rien d'imprévu n'y est ajouté,
     le % se recalcule au tour suivant après une voiture de sécurité, un arrêt, un incident. S'il manque une mesure : pas de %, on dit laquelle.
   - Rattrapages et arrêts (js/trends.js) : faits mesurés, sans simulation.
   Un calcul par tour du leader (au passage de la ligne + 1 s), mis en mémoire ; l'historique se remplit en tâche de fond. */
import { predict } from './predict.js';
import { trends } from './trends.js';
import { NEUTRAL } from './stats.js';
import { STINTS } from './relais.js';
import { FRESH } from './bonus.js';
const STINT_N = STINTS.length.toLocaleString('fr-FR'), FRESH_MED = (v => v.length ? v[v.length >> 1] : 0)(FRESH.map(f => f[1]).sort((a, b) => a - b));

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pc = p => p >= 0.995 ? '> 99 %' : p < 0.005 ? '< 1 %' : Math.round(p * 100) + ' %';
const fr = (x, d = 1) => (x < 0 ? '−' : '') + Math.abs(x).toFixed(d).replace('.', ',');
const idle = f => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 400 }) : setTimeout(f, 30));
const NAME = { S: 'tendres', M: 'mediums', H: 'durs', I: 'intermédiaires', W: 'pluie' };

/* export de la course (données OpenF1 brutes) en .f1.json.gz, pour l'analyser ailleurs ; partage natif sur iPhone */
async function exportRace(R) {
  const name = document.querySelector('#sess option:checked')?.textContent?.trim() || 'course', api = {};
  for (const [k, v] of Object.entries(R.raw || {})) api[`${k}?session_key=${R.sk}`] = v;
  let blob = new Blob([JSON.stringify({ v: 1, sk: R.sk, race: name, saved: new Date().toISOString(), api })], { type: 'application/json' });
  let fname = `${name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase()}-${R.sk}.f1.json`;
  if ('CompressionStream' in window) { blob = await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).blob(); fname += '.gz'; }
  const file = new File([blob], fname, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: fname }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fname; document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

export function PronosView(box) {
  box.addEventListener('click', e => { const b = e.target.closest('[data-act="export"]'); if (!b || !last?.R) return;
    b.disabled = true; b.textContent = 'Préparation…'; exportRace(last.R).finally(() => { b.disabled = false; b.textContent = 'Exporter cette course pour Claude'; }); });
  let busy = false, shown = '', last = null;
  const lapEnd = (R, l) => { let m = Infinity; for (const d of R.D) { const e = R.L[d.n]?.[l]?.end; if (e != null && e < m) m = e; } return m; };
  const cache = R => (R._pron ??= {});
  const run = (R, L) => { const C = cache(R); if (L in C) return C[L]; const e = lapEnd(R, L);
    C[L] = Number.isFinite(e) ? { p: predict(R, e + 1), f: trends(R, e + 1) } : null; return C[L]; };
  function backfill(R, L) { if (busy) return; const C = cache(R); let k = L; while (k >= 2 && k in C) k--; if (k < 2) return;
    busy = true; idle(() => { run(R, k); busy = false; if (last) draw(last, true); }); }

  function draw(args, force) {
    last = args; const { R, s } = args; if (!R || !s) return;
    const L = Math.max(0, ...s.rows.map(r => r.done || 0));
    if (L < 2) return put(`<p class="pr-empty">Rien à mesurer avant la fin du 2e tour.</p>`, 'early');
    const C = cache(R);
    if (!(L in C)) { put(`<p class="pr-empty">Calcul du tour ${L}…</p>`, 'wait' + L); idle(() => { run(R, L); draw(last, true); }); return; }
    backfill(R, L);
    const key = L + ':' + Object.keys(C).length; if (!force && key === shown) return;
    const out = C[L]; if (!out?.p) return put(`<p class="pr-empty">Pas de données à ce tour.</p>`, key);
    if (out.p.over) return put(`<p class="pr-empty">Course terminée : classement dans l'onglet Carte.</p>`, key);
    put(html(R, out, L), key);
  }
  function put(h, key) { if (key === shown) return; shown = key; box.innerHTML = h + `<div class="pr-exp"><button data-act="export">Exporter cette course pour Claude</button><small>Fichier .f1.json.gz avec les données OpenF1 de la course (tours, secteurs, arrêts, pneus, direction de course, écarts). Envoie-le dans la conversation.</small></div>`; }
  const code = (R, n) => esc(R.byN[n]?.code ?? n);

  const stopCell = r => !r || r.stopP == null ? '' : r.stopP >= 0.5 && r.stopMed ? `T${r.stopMed}${r.stopLo != null && r.stopHi != null && r.stopLo !== r.stopHi ? ` <small>(${r.stopLo}–${r.stopHi})</small>` : ''}` : r.stopP < 0.2 ? 'aucun' : '<small>incertain</small>';
  function winBlock(R, P, L) {
    if (P.missing) return `<div class="pr-miss"><b>Pas encore de % de victoire</b> — il manque des mesures :<ul>${P.missing.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>`;
    const C = cache(R), laps = Object.keys(C).map(Number).filter(l => l <= L && C[l]?.p?.rows).sort((a, b) => a - b);
    const best = {}; laps.forEach(l => C[l].p.rows.forEach(r => { best[r.n] = Math.max(best[r.n] || 0, r.win); }));
    const who = Object.keys(best).filter(n => best[n] >= 0.15).sort((a, b) => best[b] - best[a]).slice(0, 5).map(Number);
    const W = 340, Hh = 130, X = l => 38 + (l - 1) / Math.max(1, P.N - 1) * (W - 78), Y = p => 8 + (1 - p) * (Hh - 26);
    let svg = `<svg viewBox="0 0 ${W} ${Hh}" class="pr-svg" role="img" aria-label="Chances de victoire au fil des tours">`;
    [0, .5, 1].forEach(p => svg += `<line x1="38" x2="${W - 40}" y1="${Y(p)}" y2="${Y(p)}" stroke="#eef0f2"/><text x="33" y="${Y(p) + 4}" text-anchor="end" font-size="10" fill="#8a919b">${p * 100} %</text>`);
    for (let l = 10; l < P.N; l += 10) svg += `<text x="${X(l)}" y="${Hh - 4}" text-anchor="middle" font-size="10" fill="#8a919b">T${l}</text>`;
    svg += `<line x1="${X(L)}" x2="${X(L)}" y1="4" y2="${Hh - 16}" stroke="#111418" stroke-width="1.5"/>`;
    const ends = [];
    who.forEach(n => { const d = R.byN[n]; let p = '', pen = false, prevL = null;
      laps.forEach(l => { const r = C[l].p.rows.find(x => x.n === n); const v = r ? r.win : 0; p += (pen && l === prevL + 1 ? 'L' : 'M') + X(l).toFixed(1) + ' ' + Y(v).toFixed(1); pen = true; prevL = l; });
      svg += `<path d="${p}" fill="none" stroke="${d.col}" stroke-width="2.2" stroke-linejoin="round"${d.second ? ' stroke-dasharray="5 3"' : ''}/>`;
      const r = P.rows.find(x => x.n === n); ends.push({ y: Y(r ? r.win : 0), c: d.col, t: d.code }); });
    ends.sort((a, b) => a.y - b.y); let prev = -99; ends.forEach(e => { e.y = Math.max(e.y, prev + 11); prev = e.y; svg += `<text x="${X(L) + 5}" y="${e.y + 4}" font-size="11" font-weight="700" fill="${e.c}">${esc(e.t)}</text>`; });
    svg += '</svg>';
    const tr = P.rows.map(r => { const mv = r.now - r.median, flag = r.approx || r.assumed;
      return `<tr><td class="pr-now">${r.now}</td><td class="pr-d"><i style="background:${r.d.col}"></i>${esc(r.d.code)}${flag ? '<sup>≈</sup>' : ''}</td>
        <td class="pr-w${r.win >= 0.05 ? ' b' : ''}">${r.win < 0.005 ? '—' : pc(r.win)}</td>
        <td class="pr-p"><span style="width:${Math.round(r.podium * 100)}%"></span><em>${r.podium < 0.005 ? '—' : pc(r.podium)}</em></td>
        <td class="pr-m">${r.median}<small>${r.lo !== r.hi ? ` (${r.lo}–${r.hi})` : ''}</small>${mv > 0 ? `<b class="up">▲${mv}</b>` : mv < 0 ? `<b class="dn">▼${-mv}</b>` : ''}</td></tr>`; }).join('');
    const notes = P.rows.filter(r => r.approx || r.assumed).map(r => `${esc(r.d.code)} : ${esc(r.approx || 'aucun relais encore terminé sur son pneu dans cette course : moment de l\'arrêt pris sur les relais des courses passées')}`);
    return `<h3>Chances de victoire au fil des tours</h3>${svg}
      <table class="pr-t"><thead><tr><th>Now</th><th>Pilote</th><th>Victoire</th><th>Podium</th><th>Place prévue</th></tr></thead><tbody>${tr}</tbody></table>
      ${notes.length ? `<p class="pr-note">≈ ${notes.join(' · ')}</p>` : ''}`;
  }

  function factsBlock(R, F, N, P) {
    if (!F) return '';
    const catching = F.pairs.filter(p => p.at != null && p.at <= N).sort((a, b) => a.at - b.at);
    const near = F.pairs.filter(p => p.near > 0);
    const cl = catching.map(p => `<li><b>${code(R, p.b)}</b> revient sur <b>${code(R, p.a)}</b><span>${fr(-p.rate, 2)} s/tour</span>
        <small>écart ${fr(p.gap)} s · sous 1 s vers <b>T${p.at}</b> (${p.atHi ? `T${p.atLo}–T${p.atHi}` : `T${p.atLo} ou plus tard`}) · mesuré sur ${p.n} tours</small></li>`).join('')
      || '<li class="none">Aucun rattrapage mesurable avant l\'arrivée.</li>';
    const nl = near.map(p => `<li><b>${code(R, p.b)}</b> à ${fr(p.gap)} s de <b>${code(R, p.a)}</b>
        <small>depuis ${p.near} tour${p.near > 1 ? 's' : ''}${p.rate != null ? ` · rythme : ${p.sure ? (p.rate < 0 ? `${fr(-p.rate, 2)} s/tour plus rapide` : `${fr(p.rate, 2)} s/tour plus lent`) : 'pareil (différence non mesurable)'}` : ''}</small></li>`).join('');
    /* arrêts : tous les pilotes, avec les faits utiles */
    const order = {}; F.order.forEach((n, i) => order[n] = i + 1);
    const pr = {}; (P?.rows || []).forEach(r => pr[r.n] = r);
    const tyr = F.tyres.slice().sort((a, b) => order[a.n] - order[b.n]).map(t => { const L = t.longest;
      const beyond = L && t.age > L.len;
      const rj = t.rejoin ? `P${t.rejoin.p}${t.rejoin.behind != null ? ` devant ${code(R, t.rejoin.behind)} (${fr(t.rejoin.margin[1])} s)` : ''}${t.rejoin.ahead != null ? `, derrière ${code(R, t.rejoin.ahead)}` : ''}` : '';
      return `<tr${t.must ? ' class="must"' : ''}><td class="pr-now">${order[t.n]}</td><td class="pr-d"><i style="background:${R.byN[t.n].col}"></i>${code(R, t.n)}</td>
        <td>${esc(NAME[t.c] || t.c)} · ${t.age} t${t.inPit ? ' · <b>au stand</b>' : ''}</td>
        <td class="${beyond ? 'warn' : ''}">${L ? `${L.len} t (${code(R, L.n)})` : '—'}</td>
        <td>${t.must ? '<b>oui</b>' : 'non'}</td><td>${stopCell(pr[t.n])}</td><td class="pr-rj">${rj}</td></tr>`; }).join('');
    return `<h3>Rattrapages en cours</h3><ul class="pr-ev">${cl}</ul>
      ${nl ? `<h3>Au contact (moins d'1 s)</h3><ul class="pr-ev">${nl}</ul>` : ''}
      <h3>Arrêts</h3>
      <div class="pr-scroll"><table class="pr-t pr-ty"><thead><tr><th></th><th>Pilote</th><th>Pneu · âge</th><th>Plus long relais fini</th><th>Arrêt obligé</th><th>Arrêt prévu</th><th>S'il s'arrête maintenant</th></tr></thead><tbody>${tyr}</tbody></table></div>
      <p class="pr-note">${F.loss != null ? `Perte au stand mesurée : ${fr(F.loss)} s (${F.nStops} arrêts).` : P?.loss != null ? `Perte au stand estimée ≈ ${fr(P.loss)} s (${esc(P.lossSrc || '')}) : moins de 3 arrêts mesurés.` : 'Perte au stand : moins de 3 arrêts, pas encore mesurée.'}
        Arrêt prévu : tour le plus probable (fourchette 10-90 %), affiché quand la simulation le donne dans plus d'un cas sur deux.
        En orange : pneu plus vieux que le plus long relais déjà terminé sur ce pneu (terrain inconnu).</p>`;
  }

  /* signalements : décrochages mesurés, pénalités à purger, enquêtes en cours (messages officiels) */
  function alerts(R, P, F) {
    const li = [], drop = P.model?.drop || {}, pen = F?.pen || { time: {}, drive: {}, inv: {} };
    for (const n in drop) li.push(`<li class="a-drop"><b>${code(R, +n)}</b> perd du rythme<small>+${fr(drop[n].loss, 2)} s ${drop[n].kind === 'même' ? `dans le secteur ${drop[n].to.slice(-1)} sur ${drop[n].m} tours de suite` : `sur ${drop[n].m} secteurs de suite`} (${drop[n].from} → ${drop[n].to})${drop[n].fights ? ', bagarre déduite' : ''}, au-delà de l'usure mesurée des ${esc(NAME[drop[n].c] || drop[n].c)} · ${fr(drop[n].perLap, 2)} s/tour gardés dans la simulation jusqu'à son arrêt</small></li>`);
    for (const n in pen.time) if (pen.time[n]) li.push(`<li class="a-pen"><b>${code(R, +n)}</b> pénalité de ${pen.time[n]} s à purger<small>ajoutée à son temps final dans la simulation</small></li>`);
    for (const n in pen.drive) if (pen.drive[n]) li.push(`<li class="a-pen"><b>${code(R, +n)}</b> passage par les stands à faire<small>compté comme une perte au stand</small></li>`);
    for (const n in pen.inv) li.push(`<li class="a-inv"><b>${code(R, +n)}</b> ${pen.inv[n].after ? 'enquête après la course' : 'sous enquête'}<small>${esc(pen.inv[n].what.toLowerCase())} · pas compté tant que rien n'est décidé</small></li>`);
    return li.length ? `<h3>Signalements</h3><ul class="pr-ev pr-al">${li.join('')}</ul>` : '';
  }

  function html(R, out, L) {
    const P = out.p, F = out.f;
    return `<div class="pr">
      <div class="pr-h"><b>Pronos</b><span>tour ${L} / ${P.N} · mesuré dans la course</span></div>
      ${(() => { const w = (R.weather || []).filter(x => x.at <= lapEnd(R, L) + 1).pop(); return w ? `<p class="pr-note">Piste ${fr(w.track, 0)} °C · air ${fr(w.air, 0)} °C · ${w.rain > 0 ? '<b>pluie</b>' : 'sec'}</p>` : ''; })()}
      ${alerts(R, P, F)}
      ${winBlock(R, P, L)}
      ${factsBlock(R, F, P.N, P)}
      <details class="pr-how"><summary>Comment c'est calculé · fiabilité</summary>
        <p>Rien n'est inventé : tout vient des tours déjà courus.</p>
        <ul><li>Rythme : pente de chaque pneu mesurée sur les relais déjà courus ; écart entre pneus mesuré sur les arrêts (juste avant / juste après) ;
          niveau de chaque pilote sur ses 3 derniers tours propres.</li>
          <li>Arrêts : durée des relais apprise sur ${STINT_N} relais réels (OpenF1 2023-2026) — ceux de cette course d'abord, puis le même circuit les années passées, puis le reste —
            en tenant compte des relais en cours et de ceux courus jusqu'à l'arrivée ; règle des 2 types de pneus. Arrêt en plus : seulement quand des voitures dans la même situation (âge du pneu, tours restants) s'arrêtaient
            <i>et</i> que le calcul montre qu'il rapporte plus que la perte au stand. Perte au stand mesurée ; avant 3 arrêts, temps dans la voie des stands du circuit les années passées.</li>
          <li>Pneus neufs : le rythme juste après un arrêt est en moyenne ${fr(-FRESH_MED, 1)} s/tour meilleur que ce que prévoit l'usure linéaire (mesuré sur les courses précédentes) ; c'est compté.</li>
          <li>Dépassements : fréquence mesurée dans la course (dépassements officiels d'OpenF1 / tours à moins d'1 s)${P.pass?.p != null ? ` : ${Math.round(P.pass.p * 100)} % par tour sur ${P.pass.near} tours` : ''}.</li>
          <li>Perte de rythme : 2 ou 3 secteurs de suite plus lents que ses 5 tours précédents (+ usure mesurée), chacun au-delà de la dispersion normale, au total > 0,3 s ; ou le même secteur 2-3 tours de suite ; à moins d'1 s d'une autre voiture, le coût moyen d'une bagarre (mesuré dans la course) est déduit. La perte est gardée jusqu'à l'arrêt.</li>
          <li>Pénalités : lues dans les messages officiels de la direction de course ; à purger = ajoutées au temps final.</li>
          <li>Voitures de sécurité, VSC et abandons : fréquence, durée, lenteur, regroupement du peloton et perte au stand réduite mesurés sur ${NEUTRAL.races} courses OpenF1 (2023-2026) :
            voiture de sécurité ${fr(NEUTRAL.scPerLap * 100, 1)} % par tour, VSC ${fr(NEUTRAL.vscPerLap * 100, 1)} %, abandon ${fr(NEUTRAL.dnfPerCarLap * 100, 2)} % par voiture et par tour.</li>
          <li>Pluie (météo OpenF1) : pas de %, les rythmes mesurés sur le sec ne valent plus.</li></ul>
        <p>Test sur les 23 courses 2026 rejouées tous les 2 tours, chaque course prédite avec les seules données d'avant (score de Brier, plus bas = mieux) :
          vainqueur 0,42 contre 0,61 pour « l'ordre actuel ne bouge plus », podium 0,055 contre 0,074 (meilleur dans 19 courses sur 23) ; place finale : 1,7 place d'erreur contre 1,65 (pas meilleur).
          Arrêt prévu : a lieu dans 87 % des cas, tombe dans la fourchette 88 % du temps. % affiché sur 71 % des tours. Les échecs viennent surtout des incidents (abandon du leader, voiture de sécurité au mauvais moment).</p>
      </details></div>`;
  }
  return { draw };
}
