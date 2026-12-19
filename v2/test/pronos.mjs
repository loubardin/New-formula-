/* Banc des pronos (node test/pronos.mjs <course.f1.json.gz>) : on rejoue la course tour par tour avec seulement ce qui était connu,
   puis on compare au résultat officiel.
   1) % de victoire / podium / place (repère : « l'ordre actuel ne bouge plus ») ;
   2) rattrapages : tour annoncé où l'écart passe sous 1 s, comparé au tour réel. */
import zlib from 'zlib'; import fs from 'fs';
import F1 from '../js/engine.js'; import { predict } from '../js/predict.js'; import { trends } from '../js/trends.js';
const file = JSON.parse(zlib.gunzipSync(fs.readFileSync(process.argv[2]))), a = file.api, sk = file.sk, g = k => a[k + '?session_key=' + sk] || [];
const R = F1.build({ drivers: g('drivers'), laps: g('laps'), intervals: g('intervals'), position: g('position'), stints: g('stints'), pit: g('pit'), race_control: g('race_control'), session_result: g('session_result'), team_radio: [], grid: [], weather: g('weather'), overtakes: g('overtakes') }, sk);
const OPT = process.argv[3] ? JSON.parse(process.argv[3]) : {};
const code = n => R.byN[n]?.code ?? n, fin = {}; Object.values(R.result).forEach(o => { if (o.position) fin[o.driver_number] = o.position; });
const winner = +Object.keys(fin).find(n => fin[n] === 1);
const lapEnd = l => Math.min(...R.D.map(d => R.L[d.n]?.[l]?.end ?? Infinity));
const avg = v => v.reduce((s, x) => s + x, 0) / v.length, f = (x, d = 3) => x.toFixed(d);

/* ---- 1) % de victoire ---- */
const S = { win: [], winBase: [], pod: [], podBase: [], mae: [], maeBase: [] }, lines = [];
for (let L = 2; L < R.N; L++) { const out = predict(R, lapEnd(L) + 1, OPT); if (!out || out.over) continue;
  if (out.missing) { lines.push(`T${String(L).padStart(2)}  pas de % : ${out.missing.join(' ; ')}`); continue; }
  const rows = out.rows.filter(r => fin[r.n]), lead = out.rows.find(r => r.now === 1);
  S.win.push(rows.reduce((s, r) => s + (r.win - (r.n === winner ? 1 : 0)) ** 2, 0));
  S.winBase.push(rows.reduce((s, r) => s + ((r === lead ? 1 : 0) - (r.n === winner ? 1 : 0)) ** 2, 0));
  S.pod.push(rows.reduce((s, r) => s + (r.podium - (fin[r.n] <= 3 ? 1 : 0)) ** 2, 0) / rows.length);
  S.podBase.push(rows.reduce((s, r) => s + ((r.now <= 3 ? 1 : 0) - (fin[r.n] <= 3 ? 1 : 0)) ** 2, 0) / rows.length);
  S.mae.push(rows.reduce((s, r) => s + Math.abs(r.median - fin[r.n]), 0) / rows.length);
  S.maeBase.push(rows.reduce((s, r) => s + Math.abs(r.now - fin[r.n]), 0) / rows.length);
  lines.push(`T${String(L).padStart(2)}  ` + out.rows.slice(0, 4).map(r => `${code(r.n)} ${String(Math.round(r.win * 100)).padStart(3)} %`).join('  ') + `   (en tête : ${code(lead?.n)} ; dépassement mesuré ${Math.round(out.pass.p * 100)} %/tour sur ${out.pass.near})`); }
console.log(`Course ${file.race} — vainqueur officiel : ${code(winner)}\n`); lines.forEach(l => console.log('  ' + l));
if (S.win.length) { console.log(`\n% de victoire (${S.win.length} tours avec %)              pronos   repère « ordre figé »`);
  console.log(`  vainqueur — Brier                                    ${f(avg(S.win))}    ${f(avg(S.winBase))}`);
  console.log(`  podium — Brier par pilote                            ${f(avg(S.pod))}    ${f(avg(S.podBase))}`);
  console.log(`  place finale — erreur moyenne (places)               ${f(avg(S.mae), 2)}     ${f(avg(S.maeBase), 2)}`); }

/* ---- 2) rattrapages : tour annoncé de passage sous 1 s vs réel ---- */
const firstNear = (A, B, from) => { for (let l = from; l <= R.N; l++) { const ea = R.L[A]?.[l]?.end, eb = R.L[B]?.[l]?.end; if (ea == null || eb == null) return null;
  if (R.isPitLap(A, l) || R.isPitLap(B, l)) return 'arrêt'; if (eb - ea <= 1.0) return l; } return 'jamais'; };
const err = [], inRange = [], never = [], cut = [];
for (let L = 3; L < R.N - 1; L++) { const t = trends(R, lapEnd(L) + 1); if (!t) continue;
  t.pairs.filter(p => p.at != null && p.at <= R.N).forEach(p => { const real = firstNear(p.a, p.b, L + 1);
    if (real === 'arrêt') { cut.push(1); return; } if (real === 'jamais' || real == null) { never.push(1); return; }
    err.push(Math.abs(real - p.at)); inRange.push(real >= p.atLo && (p.atHi == null || real <= p.atHi) ? 1 : 0); }); }
const n = err.length + never.length;
console.log(`\nRattrapages annoncés (contact < 1 s avant l'arrivée) : ${n + cut.length} annonces`);
console.log(`  interrompus par un arrêt au stand : ${cut.length}`);
console.log(`  contact réel : ${err.length} / ${n} (${Math.round(err.length / n * 100)} %) ; jamais arrivé : ${never.length}`);
if (err.length) { const e = err.slice().sort((x, y) => x - y);
  console.log(`  écart entre tour annoncé et tour réel : médiane ${e[e.length >> 1]} tour(s), 90 % ≤ ${e[Math.floor(e.length * 0.9)]}`);
  console.log(`  tour réel dans la fourchette annoncée : ${Math.round(avg(inRange) * 100)} %`); }
/* décrochages détectés et pénalités connues, tour par tour */
const dr = [];
for (let L = 20; L < R.N; L++) { const o = predict(R, lapEnd(L) + 1, { NSIM: 20 }); if (!o?.model?.drop) continue;
  const d = Object.entries(o.model.drop).map(([n, v]) => `${code(+n)} +${v.loss.toFixed(2)} s (${v.from}→${v.to})`); const pen = Object.entries(o.pen?.time || {}).filter(([, v]) => v).map(([n, v]) => `${code(+n)} ${v} s`);
  if (d.length || pen.length) dr.push(`T${L} décroche : ${d.join(', ') || '—'} | pénalités en attente : ${pen.join(', ') || '—'}`); }
console.log('\n' + dr.join('\n'));
/* les pertes signalées durent-elles ? tours suivants (propres, sans arrêt) comparés aux 5 tours avant la perte */
const okL = (n, l) => { const x = R.L[n]?.[l]; return x && Number.isFinite(x.dur) && !x.out && !R.isPitLap(n, l) && !R.lapNeutral(n, l); };
const seenF = new Set(), keep = [];
for (let L = 15; L < R.N - 2; L++) { const o = predict(R, lapEnd(L) + 1, { NSIM: 5 }); for (const [n0, v] of Object.entries(o?.model?.drop || {})) { const n = +n0, key = n + ':' + v.fromLap; if (seenF.has(key)) continue; seenF.add(key);
  const before = []; for (let q = v.fromLap - 1; q > 1 && before.length < 5; q--) if (okL(n, q)) before.push(R.L[n][q].dur);
  const after = []; for (let q = L + 1; q <= Math.min(R.N, L + 3) && after.length < 2; q++) { if (R.isPitLap(n, q)) break; if (okL(n, q)) after.push(R.L[n][q].dur); }
  if (before.length >= 3 && after.length) keep.push({ who: code(n), L, d: avg(after) - avg(before) }); } }
console.log(`\nPertes signalées : ${keep.length} ; tours suivants plus lents d'au moins 0,3 s qu'avant la perte : ${keep.filter(k => k.d >= 0.3).length} (${Math.round(keep.filter(k => k.d >= 0.3).length / keep.length * 100)} %)`);
console.log('  ' + keep.map(k => `${k.who} T${k.L} ${k.d >= 0 ? '+' : ''}${k.d.toFixed(2)}`).join(' · '));
/* repère : même calcul pour tous les pilotes non signalés */
let base0 = 0, baseN = 0;
for (let L = 15; L < R.N - 2; L += 2) for (const d of R.D) { const n = d.n, before = []; for (let q = L; q > 1 && before.length < 5; q--) if (okL(n, q)) before.push(R.L[n][q].dur);
  const after = []; for (let q = L + 1; q <= Math.min(R.N, L + 3) && after.length < 2; q++) { if (R.isPitLap(n, q)) break; if (okL(n, q)) after.push(R.L[n][q].dur); }
  if (before.length >= 3 && after.length) { baseN++; if (avg(after) - avg(before) >= 0.3) base0++; } }
console.log(`  repère (tous pilotes, tous tours) : ${Math.round(base0 / baseN * 100)} % des cas plus lents d'au moins 0,3 s`);
