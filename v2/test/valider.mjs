/* Banc de validation du modèle (node test/valider.mjs <course.f1.json.gz>)
   Réglage sur la 1re moitié des tours, mesure sur la 2e. Compare au plus simple : « même secteur du tour d'avant ». */
import zlib from 'zlib'; import fs from 'fs';
import F1 from '../js/engine.js'; import { buildModel, PARAMS, median } from '../js/model.js';
const file = JSON.parse(zlib.gunzipSync(fs.readFileSync(process.argv[2]))), a = file.api, sk = file.sk, g = k => a[k + '?session_key=' + sk] || [];
const R = F1.build({ drivers: g('drivers'), laps: g('laps'), intervals: g('intervals'), position: g('position'), stints: g('stints'), pit: g('pit'), race_control: g('race_control'), session_result: g('session_result'), team_radio: [], grid: [] }, sk);
const HALF = Math.floor(R.N / 2), mae = v => median(v.map(Math.abs)), f = (x, d = 3) => x.toFixed(d);
const usable = (n, l) => { const x = R.L[n]?.[l]; return x && Number.isFinite(x.dur) && l >= 2 && !R.isPitLap(n, l) && !R.lapNeutral(n, l); };

function score(M, part) { const inPart = l => part === 1 ? l <= HALF : l > HALF; const E = { modele: [], tourAvant: [], med5: [] };
  for (const d of R.D) for (const h of M.S[d.n].hist) { if (!h.ready || h.out || !inPart(h.l)) continue; const L = R.L[d.n];
    const prev = L[h.l - 1]?.s?.[h.k]; if (!usable(d.n, h.l - 1) || !Number.isFinite(prev)) continue;
    const p5 = []; for (let j = h.l - 1; j >= h.l - 5 && j >= 2; j--) if (usable(d.n, j) && Number.isFinite(L[j].s[h.k])) p5.push(L[j].s[h.k]);
    E.modele.push(h.y - h.pred); E.tourAvant.push(h.y - prev); E.med5.push(h.y - median(p5)); }
  return E; }

/* 1) réglage sur la 1re moitié */
let best = null;
for (const Q of [0.005, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 3]) for (const OUT of [3, 4, 5]) for (const WIN_C of [60, 120, 240]) {
  const P = { ...PARAMS, Q, OUT, WIN_C }, M = buildModel(R, P), E = score(M, 1), v = mae(E.modele); if (!best || v < best.v) best = { v, P }; }
console.log('Réglage (1re moitié, tours 1–' + HALF + ') :', JSON.stringify({ Q: best.P.Q, OUT: best.P.OUT, WIN_C: best.P.WIN_C }), '→ erreur médiane', f(best.v));

/* 2) mesure sur la 2e moitié, avec ces réglages */
const M = buildModel(R, best.P), E = score(M, 2);
console.log(`\nPrévoir le PROCHAIN SECTEUR (2e moitié, ${E.modele.length} secteurs) — erreur médiane :`);
console.log('  modèle             ', f(E.modele.length ? mae(E.modele) : NaN));
console.log('  même secteur tour-1', f(mae(E.tourAvant)));
console.log('  médiane 5 tours    ', f(mae(E.med5)));
/* 3) calibration : quand le modèle dit « plus rapide/plus lent que prévu » avec ≥ 90 %, le tour SUIVANT l'est-il ? */
const cal = { faster: [0, 0], slower: [0, 0], neutral: [0, 0] };
for (const d of R.D) { const h = M.S[d.n].hist; for (let i = 0; i < h.length; i++) { const x = h[i]; if (!x.ready || x.k !== 2 || x.l <= HALF) continue;
  const l = x.l + 1; if (!usable(d.n, l)) continue; const nx = h.find(y => y.l === l && y.k === 2 && y.ready); if (!nx) continue;
  const p = M.pace(d.n, x.t), resid = R.L[d.n][l].dur - nx.lapExp; /* tour suivant vs attendu du relais */
  const cls = p.pFaster > .9 ? 'faster' : p.pSlower > .9 ? 'slower' : 'neutral';
  cal[cls][0]++; if (cls === 'faster' ? resid < 0 : cls === 'slower' ? resid > 0 : Math.abs(resid) < .4) cal[cls][1]++; } }
console.log('\nCalibration (2e moitié, verdict en fin de tour → tour suivant) :');
for (const [k, [n, ok]] of Object.entries(cal)) console.log(`  ${k === 'faster' ? 'plus rapide que prévu' : k === 'slower' ? 'plus lent que prévu  ' : 'au rythme            '} : ${n} verdicts, ${n ? Math.round(ok / n * 100) : '—'} % confirmés au tour suivant`);
/* 4) duels : écart à la même ligne 3 tours (9 lignes) plus tard. Candidats :
      constant | pente aux lignes × λ (λ réglé sur la 1re moitié) | différence de rythme du modèle × λ */
function duelSet(part, lines = 6) { const out = [];
  for (let T = 300; T < R.TEND - 400; T += 20) { const s = F1.state(R, T);
    for (const r of s.rows) { if (!r.ahead || r.inPit || r.ahead.inPit) continue; const du = M.duel(r.n, r.ahead.n, T, lines); if (!du || du.rate == null || du.gap > 5) continue;
      const lk = Object.keys(M.CROSS[r.n]).filter(k => M.CROSS[r.n][k] <= T).sort((p, q) => M.CROSS[r.n][p] - M.CROSS[r.n][q]).pop(); if (!lk) continue;
      const [l, k] = lk.split(':').map(Number); if (part === 1 ? l > HALF : l <= HALF) continue;
      const later = M.gapAtLine(r.n, r.ahead.n, (l + 3) + ':' + k); if (later == null) continue;
      const t1 = M.CROSS[r.n][(l + 3) + ':' + k], pits = n => (R.PIT[n] || []).some(p => p.out > T - 30 && p.inn < t1 + 30); if (pits(r.n) || pits(r.ahead.n) || R.NEU.some(z => z.b > T && z.a < t1)) continue;
      const pB = M.pace(r.n, T), pA = M.pace(r.ahead.n, T), dp = pB?.ready && pA?.ready ? pB.lapNow - pA.lapNow : null;
      out.push({ gap: du.gap, rate: du.rate, se: du.rateSE, dp, later, feed: r.trend }); } }
  return out; }
let LINES = 6, bestL = 1e9; for (const ln of [4, 6, 9, 12, 15]) { const d1 = duelSet(1, ln); for (const lam of [.3, .5, .6, .8, 1]) { const e = mae(d1.map(x => x.later - (x.gap + lam * x.rate * 3))); if (e < bestL) { bestL = e; LINES = ln; } } }
console.log('\nFenêtre des duels réglée sur la 1re moitié :', LINES, 'lignes de secteur (' + (LINES / 3).toFixed(1) + ' tours)');
const D1 = duelSet(1, LINES), D2 = duelSet(2, LINES); let lamR = 0, lamP = 0, bR = 1e9, bP = 1e9;
for (const lam of [0, .1, .2, .3, .4, .5, .6, .8, 1]) { const e1 = mae(D1.map(x => x.later - (x.gap + lam * x.rate * 3))); if (e1 < bR) { bR = e1; lamR = lam; }
  const z = D1.filter(x => x.dp != null), e2 = mae(z.map(x => x.later - (x.gap + lam * x.dp * 3))); if (e2 < bP) { bP = e2; lamP = lam; } }
const D2p = D2.filter(x => x.dp != null);
console.log(`\nDuels : écart à la même ligne 3 tours plus tard (2e moitié, ${D2.length} mesures) — erreur médiane :`);
console.log('  écart constant                       ', f(mae(D2.map(x => x.later - x.gap)), 2), 's');
console.log(`  pente aux lignes × ${lamR}               `, f(mae(D2.map(x => x.later - (x.gap + lamR * x.rate * 3))), 2), 's');
console.log(`  différence de rythme du modèle × ${lamP} `, f(mae(D2p.map(x => x.later - (x.gap + lamP * x.dp * 3))), 2), 's', `(${D2p.length})`);
{ let bc = 1e9, cl = [0, 0]; const z1 = D1.filter(x => x.dp != null); for (const a1 of [0, .2, .3, .4, .5]) for (const a2 of [0, .2, .3, .4, .5]) { const e = mae(z1.map(x => x.later - (x.gap + (a1 * x.rate + a2 * x.dp) * 3))); if (e < bc) { bc = e; cl = [a1, a2]; } }
  console.log(`  combiné (pente × ${cl[0]} + rythme × ${cl[1]})  `, f(mae(D2p.map(x => x.later - (x.gap + (cl[0] * x.rate + cl[1] * x.dp) * 3))), 2), 's', `(${D2p.length})`);
  console.log('  écart constant (même sous-ensemble)  ', f(mae(D2p.map(x => x.later - x.gap)), 2), 's'); }
/* certitude : quand la pente est nette (> 2 erreurs-types), le sens est-il le bon ? */
{ const z = D2.filter(x => Math.abs(x.rate) > 2 * x.se && Math.abs(x.later - x.gap) > .3); console.log('  pente nette (> 2 erreurs-types) : sens juste', Math.round(z.filter(x => Math.sign(x.rate) === Math.sign(x.later - x.gap)).length / z.length * 100) + ' %', `(${z.length})`); }
console.log('  sens du rapprochement bien prévu (|écart| change > 0,3 s) :', (() => { const z = D2p.filter(x => Math.abs(x.later - x.gap) > .3); return Math.round(z.filter(x => Math.sign(x.dp) === Math.sign(x.later - x.gap)).length / z.length * 100) + ' % (rythme) · ' + Math.round(z.filter(x => Math.sign(x.rate) === Math.sign(x.later - x.gap)).length / z.length * 100) + ' % (pente)'; })());
fs.writeFileSync(new URL('./reglages.json', import.meta.url), JSON.stringify({ Q: best.P.Q, OUT: best.P.OUT, WIN_C: best.P.WIN_C, LINES, LAMBDA: lamR }));
