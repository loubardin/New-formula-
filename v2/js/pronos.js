/* Onglet Pronos : simulation de la fin de course à chaque tour (js/predict.js), avec seulement ce qui était connu à ce moment-là.
   Un calcul par tour du leader, mis en mémoire ; l'historique des tours précédents se remplit en tâche de fond
   (un tour à la fois, quand le navigateur est libre) pour tracer l'évolution des chances de victoire. */
import { predict, PP } from './predict.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pc = p => p >= 0.995 ? '> 99 %' : p < 0.005 ? '< 1 %' : Math.round(p * 100) + ' %';
const fr = (x, d = 1) => x.toFixed(d).replace('.', ',');
const idle = f => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 400 }) : setTimeout(f, 30));

export function PronosView(box) {
  let busy = false, shown = '';
  const lapEnd = (R, l) => { let m = Infinity; for (const d of R.D) { const e = R.L[d.n]?.[l]?.end; if (e != null && e < m) m = e; } return m; };
  const cache = R => (R._pron ??= {});
  /* calcule un tour (au passage du leader sur la ligne + 1 s), une seule fois */
  const run = (R, L) => { const C = cache(R); if (L in C) return C[L]; const e = lapEnd(R, L); C[L] = Number.isFinite(e) ? predict(R, e + 1) : null; return C[L]; };
  /* remplissage de l'historique en tâche de fond : du tour courant vers le début */
  function backfill(R, L) { if (busy) return; const C = cache(R); let k = L; while (k >= 2 && k in C) k--; if (k < 2) return;
    busy = true; idle(() => { run(R, k); busy = false; if (last) draw(last, true); }); }

  let last = null;
  function draw(args, force) {
    last = args; const { R, s, T } = args; if (!R || !s) return;
    const L = Math.max(0, ...s.rows.map(r => r.done || 0));
    if (L < 2) { put(`<p class="pr-empty">Les pronos commencent après le 2e tour.</p>`, 'early'); return; }
    const C = cache(R);
    if (!(L in C)) { put(`<p class="pr-empty">Simulation du tour ${L}…</p>`, 'wait' + L); idle(() => { run(R, L); draw(last, true); }); return; }
    backfill(R, L);
    const out = C[L], key = L + ':' + Object.keys(C).length + ':' + (args.sel ?? '');
    if (!force && key === shown) return;
    if (!out) { put(`<p class="pr-empty">Pas assez de données à ce tour.</p>`, key); return; }
    if (out.over) { put(`<p class="pr-empty">Course terminée : voir le classement dans l'onglet Carte.</p>`, key); return; }
    put(html(R, out, L), key);
  }
  function put(h, key) { if (key === shown) return; shown = key; box.innerHTML = h; }

  function html(R, out, L) {
    const rows = out.rows, C = cache(R);
    /* courbe des chances de victoire, tour par tour (tours déjà simulés) */
    const laps = Object.keys(C).map(Number).filter(l => l <= L && C[l] && !C[l].over).sort((a, b) => a - b);
    const best = {}; laps.forEach(l => C[l].rows.forEach(r => { best[r.n] = Math.max(best[r.n] || 0, r.win); }));
    const who = Object.keys(best).filter(n => best[n] >= 0.15).sort((a, b) => best[b] - best[a]).slice(0, 5).map(Number);
    const W = 340, Hh = 130, X = l => 38 + (l - 1) / Math.max(1, out.N - 1) * (W - 78), Y = p => 8 + (1 - p) * (Hh - 26);
    let svg = `<svg viewBox="0 0 ${W} ${Hh}" class="pr-svg" role="img" aria-label="Chances de victoire au fil des tours">`;
    [0, .5, 1].forEach(p => svg += `<line x1="38" x2="${W - 40}" y1="${Y(p)}" y2="${Y(p)}" stroke="#eef0f2"/><text x="33" y="${Y(p) + 4}" text-anchor="end" font-size="10" fill="#8a919b">${p * 100} %</text>`);
    for (let l = 10; l < out.N; l += 10) svg += `<text x="${X(l)}" y="${Hh - 4}" text-anchor="middle" font-size="10" fill="#8a919b">T${l}</text>`;
    svg += `<line x1="${X(L)}" x2="${X(L)}" y1="4" y2="${Hh - 16}" stroke="#111418" stroke-width="1.5"/>`;
    const ends = [];
    who.forEach(n => { const d = R.byN[n]; let p = '', pen = false; laps.forEach(l => { const r = C[l].rows.find(x => x.n === n); const v = r ? r.win : 0; p += (pen ? 'L' : 'M') + X(l).toFixed(1) + ' ' + Y(v).toFixed(1); pen = true; });
      svg += `<path d="${p}" fill="none" stroke="${d.col}" stroke-width="2.2" stroke-linejoin="round"${d.second ? ' stroke-dasharray="5 3"' : ''}/>`;
      const r = rows.find(x => x.n === n); ends.push({ y: Y(r ? r.win : 0), c: d.col, t: d.code }); });
    ends.sort((a, b) => a.y - b.y); let prev = -99; ends.forEach(e => { e.y = Math.max(e.y, prev + 11); prev = e.y; svg += `<text x="${X(L) + 5}" y="${e.y + 4}" font-size="11" font-weight="700" fill="${e.c}">${esc(e.t)}</text>`; });
    svg += '</svg>';
    /* tableau */
    const tr = rows.filter(r => r.dnf < 0.5).map(r => { const mv = r.now - r.median;
      return `<tr><td class="pr-now">${r.now}</td><td class="pr-d"><i style="background:${r.d.col}"></i>${esc(r.d.code)}</td>
        <td class="pr-w${r.win >= 0.05 ? ' b' : ''}">${r.win < 0.005 ? '—' : pc(r.win)}</td>
        <td class="pr-p"><span style="width:${Math.round(r.podium * 100)}%"></span><em>${r.podium < 0.005 ? '—' : pc(r.podium)}</em></td>
        <td class="pr-m">${r.median}<small>${r.lo !== r.hi ? ` (${r.lo}–${r.hi})` : ''}</small>${mv > 0 ? `<b class="up">▲${mv}</b>` : mv < 0 ? `<b class="dn">▼${-mv}</b>` : ''}</td></tr>`; }).join('');
    /* court terme : voisins qui peuvent passer devant dans les 3 tours */
    const code = n => esc(R.byN[n]?.code ?? n);
    const ev = out.pairs.filter(p => p.p >= 0.15).sort((a, b) => b.p - a.p).slice(0, 6)
      .map(p => `<li><b>${code(p.b)}</b> passe devant <b>${code(p.a)}</b><span>${pc(p.p)}</span><small>à ${fr(Math.max(0, p.gap))} s</small></li>`).join('')
      || '<li class="none">Aucun changement de place probable entre voisins.</li>';
    const M = out.model;
    return `<div class="pr">
      <div class="pr-h"><b>Fin de course simulée</b><span>${out.nsim} courses · tour ${L} / ${out.N}</span></div>
      <h3>Chances de victoire au fil des tours</h3>${svg}
      <table class="pr-t"><thead><tr><th>Now</th><th>Pilote</th><th>Victoire</th><th>Podium</th><th>Place prévue</th></tr></thead><tbody>${tr}</tbody></table>
      <h3>Dans les ${PP.H} prochains tours</h3><ul class="pr-ev">${ev}</ul>
      <details class="pr-how"><summary>Comment c'est calculé · fiabilité</summary>
        <p>À chaque tour, la fin de course est simulée ${out.nsim} fois avec seulement ce qui était connu à ce moment-là :</p>
        <ul><li>temps au tour = niveau du pilote + type de pneu + usure × âge − carburant × tour, ajusté sur les tours propres déjà courus
          (usure mesurée : tendre ${fr(M.deg.S, 3)}, medium ${fr(M.deg.M, 3)}, dur ${fr(M.deg.H, 3)} s par tour d'âge) ;</li>
        <li>arrêts : quand le pneu atteint la durée de relais observée dans la course, s'ils sont obligatoires ou rentables (perte au stand ${fr(M.loss)} s) ;</li>
        <li>dépassement : 50 % par tour avec 1 s/tour d'avance, sinon bloqué derrière ; voiture de sécurité 1,2 % par tour.</li></ul>
        <p>Test sur le replay d'Abu Dhabi (seule course testée) : meilleur que « l'ordre actuel ne bouge plus » pour le vainqueur, le podium et les places
          (erreur de place 1,2 contre 1,6) ; dépassements entre voisins à 3 tours bien calibrés. Les arrêts au stand ne sont pas encore prévus
          mieux que le hasard : ils ne sont pas affichés. La victoire de Verstappen n'a été vue qu'au dernier moment (≤ 16 % avant le tour 56).</p>
      </details></div>`;
  }
  return { draw };
}
