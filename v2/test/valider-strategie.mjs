/* Usure et stratégie, mesurées sur la course (node test/valider-strategie.mjs <course.f1.json.gz>) */
import zlib from 'zlib'; import fs from 'fs';
import F1 from '../js/engine.js'; import { buildModel, PARAMS, median, theilSen } from '../js/model.js';
const file = JSON.parse(zlib.gunzipSync(fs.readFileSync(process.argv[2]))), a = file.api, sk = file.sk, g = k => a[k + '?session_key=' + sk] || [];
const R = F1.build({ drivers: g('drivers'), laps: g('laps'), intervals: g('intervals'), position: g('position'), stints: g('stints'), pit: g('pit'), race_control: g('race_control'), session_result: g('session_result'), team_radio: [], grid: [] }, sk);
const M = buildModel(R, { ...PARAMS, ...JSON.parse(fs.readFileSync(new URL('./reglages.json', import.meta.url))) });
const f = (x, d = 2) => (x > 0 ? '+' : '') + x.toFixed(d), usable = (n, l) => { const x = R.L[n]?.[l]; return x && Number.isFinite(x.dur) && l >= 2 && !R.isPitLap(n, l) && !R.lapNeutral(n, l); };
/* effet commun par tour (pour isoler l'usure de l'évolution de la piste) */
const C = [0, 0]; for (let l = 2; l <= R.N; l++) { const d = R.D.map(x => usable(x.n, l) && usable(x.n, l - 1) ? R.L[x.n][l].dur - R.L[x.n][l - 1].dur : NaN); C[l] = C[l - 1] + (Number.isFinite(median(d)) ? median(d) : 0); }
/* 1) usure par composé : pente de chaque relais (≥ 6 tours propres), brute et corrigée de l'effet commun */
const byC = {};
for (const d of R.D) for (const st of R.ST[d.n] || []) { const laps = []; for (let l = st.from + 1; l <= (st.to ?? R.N); l++) if (usable(d.n, l)) laps.push(l); if (laps.length < 6) continue;
  const raw = theilSen(laps.map(l => [l, R.L[d.n][l].dur])).b, net = theilSen(laps.map(l => [l, R.L[d.n][l].dur - C[l]])).b; (byC[st.c] ??= []).push({ raw, net, n: laps.length, code: d.code }); }
console.log('Usure par composé (pente d\'un relais, médiane, s/tour) :');
for (const [c, v] of Object.entries(byC)) console.log(`  ${c} : brute ${f(median(v.map(x => x.raw)), 3)} · corrigée de la piste ${f(median(v.map(x => x.net)), 3)} (${v.length} relais)`);
console.log('  (effet commun piste + carburant sur la course :', f((C[R.N - 1] - C[3]) / (R.N - 4), 3), 's/tour)');
/* 2) décrochage : pente des 5 derniers tours > pente du relais de plus de X → les 3 tours suivants sont-ils plus lents que la tendance ? */
const drops = { oui: [], non: [] };
for (const d of R.D) for (let T = 900; T < R.TEND - 300; T += 90) { const w = M.wear(d.n, T); if (!w || w.drop == null) continue; const p = M.pace(d.n, T); if (!p?.ready) continue;
  const h = M.S[d.n].hist, cur = h.filter(x => x.t <= T).pop(); const futur = []; for (let l = cur.l + 1; l <= cur.l + 3; l++) if (usable(d.n, l)) futur.push(R.L[d.n][l].dur - (p.lapExp + p.b * (l - cur.l)));
  if (futur.length < 2) continue; (w.drop > 0.08 ? drops.oui : drops.non).push(median(futur)); }
console.log('\nDécrochage (pente récente > pente du relais + 0,08 s/tour) → 3 tours suivants vs tendance :');
console.log('  signalé     :', f(median(drops.oui)), 's/tour', `(${drops.oui.length})`); console.log('  non signalé :', f(median(drops.non)), 's/tour', `(${drops.non.length})`);
/* 3) gain des pneus neufs : 2 premiers tours lancés du nouveau relais vs 3 derniers de l'ancien (corrigé de la piste) */
const gains = []; for (const d of R.D) for (const p of R.PIT[d.n] || []) { const old = [], nw = []; for (let l = p.lap - 3; l < p.lap; l++) if (usable(d.n, l)) old.push(R.L[d.n][l].dur - C[l]);
  for (let l = p.lap + 2; l <= p.lap + 3; l++) if (usable(d.n, l)) nw.push(R.L[d.n][l].dur - C[l]); if (old.length >= 2 && nw.length >= 1) gains.push({ g: median(nw) - median(old), code: d.code, lap: p.lap }); }
console.log('\nGain des pneus neufs (2 premiers tours lancés vs 3 derniers tours de l\'ancien relais) :', f(median(gains.map(x => x.g))), 's/tour', `(${gains.length} arrêts)`);
/* 4) place de ressortie annoncée 5 s avant l'entrée au stand vs place réelle 30 s après la sortie */
let ok = 0, tot = 0, off = []; for (const d of R.D) for (const p of R.PIT[d.n] || []) { const s0 = F1.state(R, p.inn - 5), r0 = s0.rows.find(x => x.n === d.n); if (!r0?.rejoin) continue;
  const s1 = F1.state(R, p.out + 30), r1 = s1.rows.find(x => x.n === d.n); if (!r1) continue; tot++; off.push(r1.pos - r0.rejoin); if (Math.abs(r1.pos - r0.rejoin) <= 1) ok++; }
console.log('Place de ressortie annoncée juste avant l\'arrêt : juste à ±1 place dans', Math.round(ok / tot * 100) + ' %', `des ${tot} arrêts · erreur médiane ${median(off.map(Math.abs))} place(s)`);
