/* Mesure, sur les courses passées, ce que la simulation ne peut pas voir dans la course en cours :
   fréquence des voitures de sécurité et VSC, leur durée, abandons, lenteur sous neutralisation, écarts au redémarrage, perte au stand sous neutralisation.
   node test/neutralisations.mjs <dossier>  →  écrit js/stats.js (valeurs mesurées + leur source)
   Sources : historique.json.gz (direction de course + classements 2023-2025) et les fichiers de course 2026 du dossier. */
import fs from 'fs'; import zlib from 'zlib'; import path from 'path';
import F1 from '../js/engine.js';
const dir = process.argv[2] || 'data', read = f => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
const med = v => { const w = v.filter(Number.isFinite).sort((a, b) => a - b); return w.length ? w[w.length >> 1] : null; };
const races = []; /* { year, circuit, N, starters, dnf, neu: [{type, from, to}] } */
const scan = (year, circuit, N, rc, res) => { const neu = []; let open = null;
  for (const m of rc) { const msg = (m.msg || '').toUpperCase(), lap = m.lap ?? 0;
    if (/VSC DEPLOYED|VIRTUAL SAFETY CAR DEPLOYED/.test(msg)) { if (!open) open = { type: 'VSC', from: lap }; }
    else if (/SAFETY CAR DEPLOYED/.test(msg)) { if (!open || open.type === 'VSC') open = { type: 'SC', from: lap }; }
    else if (/^RED FLAG/.test(msg)) { if (open) { open.to = lap; neu.push(open); } open = null; if (!neu.some(z => z.type === 'RED' && Math.abs(z.from - lap) <= 3)) neu.push({ type: 'RED', from: lap, to: lap }); }
    else if (open && /VSC ENDING|VIRTUAL SAFETY CAR ENDING|SAFETY CAR IN THIS LAP/.test(msg)) { open.to = lap; neu.push(open); open = null; } }
  const starters = res.filter(r => !r.dns).length, dnf = res.filter(r => r.dnf).length;
  if (N > 10 && starters > 10) races.push({ year, circuit, N, starters, dnf, neu }); };
const H = read(path.join(dir, 'historique.json.gz'));
for (const r of Object.values(H.races)) scan(r.year, r.circuit, Math.max(0, ...r.res.map(x => x.laps || 0)), r.rc, r.res);
/* 2026 : depuis les fichiers de course, plus les mesures fines (lenteur, redémarrage, perte au stand) */
const scRatio = [], vscRatio = [], restart = [], lossN = [], lossG = [];
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.f1.json.gz'))) { const o = read(path.join(dir, f)), sk = o.sk, g = k => o.api[k + '?session_key=' + sk] || [];
  if (!g('laps').length) continue;
  const R = F1.build({ drivers: g('drivers'), laps: g('laps'), intervals: g('intervals'), position: g('position'), stints: g('stints'), pit: g('pit'), race_control: g('race_control'), session_result: g('session_result'), team_radio: [], grid: [] }, sk);
  scan(2026, o.race, R.N, g('race_control').map(m => ({ lap: m.lap_number, msg: m.message })), g('session_result').map(r => ({ n: r.driver_number, laps: r.number_of_laps, dnf: r.dnf, dns: r.dns })));
  const pl = F1.measurePitLoss(R); lossN.push(...pl.all.neutral); lossG.push(...pl.all.green);
  /* tours du premier sous neutralisation, rapportés à la médiane des tours normaux */
  const lead = R.D.map(d => d.n), greenMed = med(R.D.flatMap(d => (R.L[d.n] || []).filter((a, l) => a && l > 1 && !R.isPitLap(d.n, l) && !R.lapNeutral(d.n, l)).map(a => a.dur)));
  for (const z of R.NEU) { if (z.type === 'RED') continue; const v = [];
    for (const n of lead) for (let l = 2; l < (R.L[n] || []).length; l++) { const a = R.L[n][l]; if (!a || !Number.isFinite(a.dur) || R.isPitLap(n, l)) continue; if (a.st >= z.a && a.end <= z.b) v.push(a.dur / greenMed); }
    if (v.length) (z.type === 'SC' ? scRatio : vscRatio).push(med(v));
    /* écarts entre voitures qui se suivent au premier passage après la fin de la voiture de sécurité */
    if (z.type === 'SC') { const ends = R.D.map(d => { const L = R.L[d.n] || []; for (let l = 1; l < L.length; l++) if (L[l]?.end > z.b) return L[l].end; return null; }).filter(Number.isFinite).sort((a, b) => a - b);
      for (let i = 1; i < Math.min(ends.length, 15); i++) { const d = ends[i] - ends[i - 1]; if (d > 0 && d < 3) restart.push(d); } } } }
/* fréquences par tour de course « verte » */
let green = 0, nSC = 0, nVSC = 0, nRED = 0; const durSC = [], durVSC = [], carLaps = [], dnfs = [];
for (const r of races) { const neuL = r.neu.reduce((s, z) => s + Math.max(1, (z.to ?? z.from) - z.from + 1), 0); green += Math.max(0, r.N - neuL);
  r.neu.forEach(z => { const d = z.to != null ? z.to - z.from + 1 : null; if (z.type === 'SC') { nSC++; if (d && d <= 12) durSC.push(d); } else if (z.type === 'VSC') { nVSC++; if (d && d <= 8) durVSC.push(d); } else nRED++; });
  carLaps.push(r.starters * r.N); dnfs.push(r.dnf); }
const sum = v => v.reduce((s, x) => s + x, 0);
const S = { source: `${races.length} courses (${[...new Set(races.map(r => r.year))].sort().join(', ')}), OpenF1 ; calculé le ${new Date().toISOString().slice(0, 10)}`,
  races: races.length, scPerLap: nSC / green, vscPerLap: nVSC / green, redPerLap: nRED / green, scLaps: durSC, vscLaps: durVSC,
  dnfPerCarLap: sum(dnfs) / sum(carLaps), scLapRatio: med(scRatio), vscLapRatio: med(vscRatio), restartGap: med(restart),
  lossNeutral: med(lossN), lossGreen: med(lossG), nLossNeutral: lossN.length };
console.log(S);
fs.writeFileSync(new URL('../js/stats.js', import.meta.url), `/* Mesuré sur les courses passées par test/neutralisations.mjs — ne pas modifier à la main.\n   ${S.source} */\nexport const NEUTRAL = ${JSON.stringify(S)};\n`);
