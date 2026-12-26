/* Diagnostic : quelle part de la simulation apporte quelque chose ? Compare, pour la place finale (pilotes classés) :
   A « ordre figé » ; B ordre corrigé des arrêts obligatoires restants (perte au stand mesurée) et pénalités ;
   C = B + k × écart de rythme mesuré × tours restants, pour plusieurs k (part des écarts de rythme qui « tient » jusqu'à l'arrivée).
   node test/bases.mjs <fichiers…> */
import zlib from 'zlib'; import fs from 'fs';
import F1 from '../js/engine.js'; import { predict } from '../js/predict.js'; import { trends } from '../js/trends.js';
const K = [0, 0.25, 0.5, 0.75, 1], acc = { A: [], B: [] }; K.forEach(k => acc['C' + k] = []);
const byPhase = {};
for (const f of process.argv.slice(2)) { const o = JSON.parse(zlib.gunzipSync(fs.readFileSync(f))), sk = o.sk, g = k => o.api[k + '?session_key=' + sk] || [];
  if (!g('laps').length) continue;
  const R = F1.build({ drivers: g('drivers'), laps: g('laps'), intervals: g('intervals'), position: g('position'), stints: g('stints'), pit: g('pit'), race_control: g('race_control'), session_result: g('session_result'), team_radio: [], grid: [], weather: g('weather'), overtakes: g('overtakes') }, sk);
  const fin = {}; Object.values(R.result).forEach(x => { if (x.position) fin[x.driver_number] = x.position; });
  const lapEnd = l => Math.min(...R.D.map(d => R.L[d.n]?.[l]?.end ?? Infinity));
  for (let L = 3; L < R.N; L += 2) { const T = lapEnd(L) + 1, t = trends(R, T), p = predict(R, T, { NSIM: 1, NEUTRAL: false }); if (!t || !p?.model?.base) continue;
    const M = p.model, loss = t.loss ?? 22, rem = R.N - L, tyr = {}; t.tyres.forEach(x => tyr[x.n] = x);
    const cars = t.order.map((n, i) => { const x = tyr[n]; const tm = R.L[n][Math.max(...Object.keys(R.L[n]).map(Number).filter(l => R.L[n][l]?.end <= T))]?.end ?? 0;
      const done = Object.keys(R.L[n]).map(Number).filter(l => R.L[n][l]?.end <= T).length;
      const virt = tm + (x?.must ? loss : 0) + (t.pen.time[n] || 0);
      const pace = M.base[n] != null && x && M.seen.includes(x.c) ? M.base[n] + M.off[x.c] + M.slope[x.c] * (x.age + rem / 2) : null;
      return { n, i, done, virt, pace }; }).filter(c => fin[c.n]);
    if (cars.length < 5) continue;
    const mp = cars.map(c => c.pace).filter(Number.isFinite).sort((a, b) => a - b)[cars.length >> 1];
    const rank = key => { const s = cars.slice().sort((a, b) => (b.done - a.done) || (key(a) - key(b))); const r = {}; s.forEach((c, i) => r[c.n] = i + 1); return r; };
    const ranks = { A: rank(c => c.i), B: rank(c => c.virt) }; K.forEach(k => ranks['C' + k] = rank(c => c.virt + k * ((c.pace ?? mp) - mp) * rem));
    /* place réelle parmi ces pilotes */
    const truth = {}; cars.slice().sort((a, b) => fin[a.n] - fin[b.n]).forEach((c, i) => truth[c.n] = i + 1);
    const ph = L < 0.4 * R.N ? 'début' : L < 0.75 * R.N ? 'milieu' : 'fin';
    for (const key in ranks) { const e = cars.reduce((s, c) => s + Math.abs(ranks[key][c.n] - truth[c.n]), 0) / cars.length; acc[key].push(e); ((byPhase[ph] ??= {})[key] ??= []).push(e); } } }
const avg = v => (v.reduce((s, x) => s + x, 0) / v.length).toFixed(3);
console.log('erreur moyenne de place (pilotes classés), ' + acc.A.length + ' tours :');
for (const k in acc) console.log(`  ${k.padEnd(6)} ${avg(acc[k])}   ` + Object.entries(byPhase).map(([ph, o]) => `${ph} ${avg(o[k])}`).join('  '));
