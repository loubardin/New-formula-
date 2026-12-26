/* Écart mesuré entre les tours réels juste après un arrêt (tours 1 à 15 du nouveau relais) et ce que le modèle de rythme prévoyait
   2 tours avant l'arrêt : le modèle linéaire sous-estime le gain des pneus neufs. Une valeur par course (médiane), dans js/bonus.js ;
   la simulation n'utilise que les courses antérieures à celle qu'elle prédit.  node test/bonus-pneus.mjs <fichiers…> */
import zlib from 'zlib'; import fs from 'fs';
import F1 from '../js/engine.js'; import { predict } from '../js/predict.js';
const out = [];
for (const f of process.argv.slice(2)) { const o = JSON.parse(zlib.gunzipSync(fs.readFileSync(f))), sk = o.sk, g = k => o.api[k + '?session_key=' + sk] || [];
  if (!g('laps').length) continue;
  const R = F1.build({ drivers: g('drivers'), laps: g('laps'), intervals: g('intervals'), position: g('position'), stints: g('stints'), pit: g('pit'), race_control: g('race_control'), session_result: g('session_result'), team_radio: [], grid: [] }, sk);
  const ok = (n, l) => { const a = R.L[n]?.[l]; return a && Number.isFinite(a.dur) && !a.out && !R.isPitLap(n, l) && !R.lapNeutral(n, l); }, res = [];
  for (const n in R.PIT) for (const p of R.PIT[n]) { const L0 = p.lap - 2; if (L0 < 5) continue; const T = R.L[n][L0]?.end; if (!T) continue;
    const M = predict(R, T + 0.5, { NSIM: 1, FRESH: 0 })?.model; if (!M?.base?.[n]) continue;
    const st2 = (R.ST[n] || []).filter(s => s.from <= p.lap + 3).pop(), st1 = (R.ST[n] || []).filter(s => s.from <= L0).pop();
    if (!st1 || !st2 || st1 === st2 || !M.seen.includes(st2.c)) continue;
    for (let l = st2.from + 1; l <= st2.from + 15; l++) if (ok(+n, l)) res.push(R.L[n][l].dur - (M.base[n] + M.off[st2.c] + M.slope[st2.c] * (st2.age0 + l - st2.from))); }
  if (res.length >= 20) { res.sort((a, b) => a - b); out.push([sk, +res[res.length >> 1].toFixed(3), res.length]); console.log(o.race, res[res.length >> 1].toFixed(2), res.length); } }
fs.writeFileSync(new URL('../js/bonus.js', import.meta.url), `/* Gain des pneus neufs non vu par le modèle linéaire, mesuré course par course (test/bonus-pneus.mjs) : [clé de course, écart médian (s/tour), nombre de tours] */\nexport const FRESH = ${JSON.stringify(out)};\n`);
