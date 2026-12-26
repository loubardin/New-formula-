/* Enregistre toutes les prédictions d'une course (un tour sur 2) avec la vérité, pour analyser la saison :
   node test/saison.mjs <course.f1.json.gz> <sortie.json> [options JSON pour predict]
   Une ligne par (tour, pilote) : % victoire, % podium, place médiane, place actuelle, place finale réelle, abandon, approximations. */
import zlib from 'zlib'; import fs from 'fs';
import F1 from '../js/engine.js'; import { predict } from '../js/predict.js';
const file = JSON.parse(zlib.gunzipSync(fs.readFileSync(process.argv[2]))), a = file.api, sk = file.sk, g = k => a[k + '?session_key=' + sk] || [];
const OPT = process.argv[4] ? JSON.parse(process.argv[4]) : {};
const R = F1.build({ drivers: g('drivers'), laps: g('laps'), intervals: g('intervals'), position: g('position'), stints: g('stints'), pit: g('pit'), race_control: g('race_control'), session_result: g('session_result'), team_radio: [], grid: [], weather: g('weather'), overtakes: g('overtakes') }, sk);
const fin = {}, dnf = {}; Object.values(R.result).forEach(o => { if (o.position) fin[o.driver_number] = o.position; if (o.dnf) dnf[o.driver_number] = 1; });
const lapEnd = l => Math.min(...R.D.map(d => R.L[d.n]?.[l]?.end ?? Infinity));
const out = { race: file.race, sk, N: R.N, rows: [], missing: [] };
for (let L = 2; L < R.N; L += 2) { const p = predict(R, lapEnd(L) + 1, { NSIM: 300, ...OPT }); if (!p || p.over) continue;
  if (p.missing) { out.missing.push(L); continue; }
  for (const r of p.rows) out.rows.push({ L, n: r.n, code: r.d.code, win: r.win, pod: r.podium, med: r.median, exp: r.exp, now: r.now, fin: fin[r.n] ?? null, dnf: !!dnf[r.n], approx: !!(r.approx || r.assumed), stopP: r.stopP, stopMed: r.stopMed, stopLo: r.stopLo, stopHi: r.stopHi, next: (R.PIT[r.n] || []).map(q => q.lap).filter(l => l > L).sort((a, b) => a - b)[0] ?? null, p: Array.from(r.p).map(v => +v.toFixed(4)) }); }
fs.writeFileSync(process.argv[3], JSON.stringify(out));
