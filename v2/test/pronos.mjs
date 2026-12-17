/* Banc des pronos (node test/pronos.mjs <course.f1.json.gz>) : on rejoue la course tour par tour,
   on simule la fin à chaque tour avec seulement ce qui était connu, puis on compare au résultat officiel.
   Scores (plus bas = mieux) comparés à des repères naïfs : « l'ordre actuel ne bouge plus » et « fréquence moyenne ». */
import zlib from 'zlib'; import fs from 'fs';
import F1 from '../js/engine.js'; import { predict } from '../js/predict.js';
const file = JSON.parse(zlib.gunzipSync(fs.readFileSync(process.argv[2]))), a = file.api, sk = file.sk, g = k => a[k + '?session_key=' + sk] || [];
const R = F1.build({ drivers: g('drivers'), laps: g('laps'), intervals: g('intervals'), position: g('position'), stints: g('stints'), pit: g('pit'), race_control: g('race_control'), session_result: g('session_result'), team_radio: [], grid: [] }, sk);
const code = n => R.byN[n]?.code ?? n, fin = {}; Object.values(R.result).forEach(o => { if (o.position) fin[o.driver_number] = o.position; });
const OPT = process.argv[3] ? JSON.parse(process.argv[3]) : {};
const winner = +Object.keys(fin).find(n => fin[n] === 1), H = 3;
/* première voiture à boucler chaque tour (= leader sur la piste) */
const lapEnd = l => Math.min(...R.D.map(d => R.L[d.n]?.[l]?.end ?? Infinity));
const orderAt = l => R.D.filter(d => R.L[d.n]?.[l]?.end != null).sort((x, y) => R.L[x.n][l].end - R.L[y.n][l].end).map(d => d.n);
const S = { win: [], winBase: [], winLL: [], pod: [], podBase: [], mae: [], maeBase: [], sw: [], swP: [], st: [], stP: [] }, lines = [];
const t0 = Date.now();
for (let L = 3; L < R.N; L++) { const T = lapEnd(L) + 1, out = predict(R, T, OPT); if (!out || out.over) continue;
  const rows = out.rows.filter(r => fin[r.n]);
  /* vainqueur : Brier multi-classes et log-perte */
  S.win.push(rows.reduce((s, r) => s + (r.win - (r.n === winner ? 1 : 0)) ** 2, 0));
  const lead = rows.find(r => r.now === 1); S.winBase.push(rows.reduce((s, r) => s + ((r === lead ? 1 : 0) - (r.n === winner ? 1 : 0)) ** 2, 0));
  S.winLL.push(-Math.log(Math.max(0.005, rows.find(r => r.n === winner)?.win ?? 0)));
  /* podium */
  S.pod.push(rows.reduce((s, r) => s + (r.podium - (fin[r.n] <= 3 ? 1 : 0)) ** 2, 0) / rows.length);
  S.podBase.push(rows.reduce((s, r) => s + ((r.now <= 3 ? 1 : 0) - (fin[r.n] <= 3 ? 1 : 0)) ** 2, 0) / rows.length);
  /* place finale */
  S.mae.push(rows.reduce((s, r) => s + Math.abs(r.median - fin[r.n]), 0) / rows.length);
  S.maeBase.push(rows.reduce((s, r) => s + Math.abs(r.now - fin[r.n]), 0) / rows.length);
  /* court terme : dépassements entre voisins et arrêts dans les 3 tours */
  if (L + H <= R.N) { const o = orderAt(L + H), rk = {}; o.forEach((n, i) => rk[n] = i);
    out.pairs.forEach(p => { if (rk[p.a] == null || rk[p.b] == null) return; S.sw.push(rk[p.b] < rk[p.a] ? 1 : 0); S.swP.push(p.p); });
    out.rows.forEach(r => { const st = (R.PIT[r.n] || []).some(p => p.lap > L && p.lap <= L + H); S.st.push(st ? 1 : 0); S.stP.push(r.stopSoon); }); }
  if (L % 3 === 0 || L >= R.N - 4) lines.push(`T${String(L).padStart(2)}  ` + out.rows.slice(0, 4).map(r => `${code(r.n)} ${String(Math.round(r.win * 100)).padStart(3)} %`).join('  ') + `   (en tête : ${code(lead.n)})`);
}
const avg = v => v.reduce((s, x) => s + x, 0) / v.length, f = (x, d = 3) => x.toFixed(d);
const brier = (p, y) => avg(p.map((v, i) => (v - y[i]) ** 2)), rate = v => avg(v);
console.log(`Course ${file.race} — vainqueur officiel : ${code(winner)} — ${S.win.length} tours simulés (${Math.round((Date.now() - t0) / S.win.length)} ms par tour)\n`);
console.log('Probabilité de victoire des 4 favoris, tour par tour :'); lines.forEach(l => console.log('  ' + l));
console.log('\nScores (moyenne sur les tours ; plus bas = mieux)        pronos   repère « ordre figé »');
console.log(`  vainqueur — Brier                                    ${f(avg(S.win))}    ${f(avg(S.winBase))}`);
console.log(`  vainqueur — log-perte                                ${f(avg(S.winLL))}    —`);
console.log(`  podium — Brier par pilote                            ${f(avg(S.pod))}    ${f(avg(S.podBase))}`);
console.log(`  place finale — erreur moyenne (places)               ${f(avg(S.mae), 2)}     ${f(avg(S.maeBase), 2)}`);
const sr = rate(S.sw), stR = rate(S.st);
console.log(`\nCourt terme (${H} tours)                                 pronos   repère « fréquence moyenne »`);
console.log(`  voisin qui passe devant — Brier (${S.sw.length} cas, ${Math.round(sr * 100)} % arrivés)   ${f(brier(S.swP, S.sw))}    ${f(brier(S.sw.map(() => sr), S.sw))}`);
console.log(`  arrêt au stand — Brier (${S.st.length} cas, ${Math.round(stR * 100)} % arrivés)        ${f(brier(S.stP, S.st))}    ${f(brier(S.st.map(() => stR), S.st))}`);
/* calibration : regroupe les probabilités annoncées et regarde la fréquence réelle */
const cal = (p, y, name) => { const B = [[0, .1], [.1, .3], [.3, .5], [.5, .7], [.7, .9], [.9, 1.01]]; console.log(`\nCalibration — ${name}`);
  B.forEach(([lo, hi]) => { const k = p.map((v, i) => i).filter(i => p[i] >= lo && p[i] < hi); if (k.length) console.log(`  annoncé ${Math.round(lo * 100)}–${Math.min(100, Math.round(hi * 100))} % : ${String(k.length).padStart(4)} cas, arrivé ${Math.round(avg(k.map(i => y[i])) * 100)} %`); }); };
cal(S.swP, S.sw, 'voisin qui passe devant en 3 tours'); cal(S.stP, S.st, 'arrêt dans les 3 tours');
