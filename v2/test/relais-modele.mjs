/* Construit js/relais.js : tous les relais secs des courses passées (2023-2026), pour le modèle d'arrêts de la simulation.
   Chaque relais : [course, circuit, pneu, longueur (tours), fini par un arrêt ? 1 : 0 (0 = couru jusqu'à l'arrivée), tours de la course].
   La simulation n'utilise que les courses ANTÉRIEURES à celle qu'elle prédit.
   node test/relais-modele.mjs <dossier> */
import fs from 'fs'; import zlib from 'zlib'; import path from 'path';
import F1 from '../js/engine.js';
const dir = process.argv[2] || 'data', read = f => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
const C = { SOFT: 'S', MEDIUM: 'M', HARD: 'H' }, rows = [], circuits = [], races = [], lanes = [];
const medv = v => { v = v.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
/* temps dans la voie des stands (médiane des arrêts normaux, 10 à 60 s) */
const lane = (sk, circuit, durs, loss) => { const m = medv(durs.filter(d => d > 10 && d < 60)); if (m) lanes.push([+sk, ci(circuit), +m.toFixed(2), loss == null ? null : +loss.toFixed(2)]); };
const ci = c => { let i = circuits.indexOf(c); if (i < 0) { circuits.push(c); i = circuits.length - 1; } return i; };
/* date de chaque course (ordre chronologique) : clé de session OpenF1, croissante dans le temps */
const add = (sk, circuit, N, stints, pits, dnfLaps) => { if (!stints?.length || !N) return; races.push(+sk);
  const by = {}; stints.forEach(s => (by[s.n] ??= []).push(s));
  for (const n in by) { const ss = by[n].sort((a, b) => a.from - b.from), last = dnfLaps[n] ?? N;
    const used = new Set();
    ss.forEach((s, i) => { if (s.c) used.add(s.c); const c = C[s.c]; if (!c || s.from == null) return; const nx = ss[i + 1];
      const to = nx ? nx.from - 1 : Math.min(s.to ?? last, last), len = (s.age0 || 0) + (to - s.from + 1);
      /* fini par un arrêt si un relais suit ; sinon « censuré » (arrivée ou abandon) */
      if (len > 0) rows.push([+sk, ci(circuit), c, len, nx ? 1 : 0, N, s.from, used.size >= 2 ? 1 : 0, Math.min(to, last)]); }); } };
const H = read(path.join(dir, 'historique.json.gz'));
for (const [sk, r] of Object.entries(H.races)) { const N = Math.max(0, ...r.res.map(x => x.laps || 0)), dl = {}; r.res.forEach(x => { if (x.dnf) dl[x.n] = x.laps; });
  add(sk, r.circuit, N, r.stints, r.pit, dl); lane(sk, r.circuit, (r.pit || []).map(p => p.dur), null); }
const MAP = { 11234: 'Melbourne', 11245: 'Shanghai', 11253: 'Suzuka', 11261: 'Sakhir', 11269: 'Jeddah', 11280: 'Miami', 11291: 'Montreal', 11299: 'Monte Carlo', 11307: 'Catalunya', 11315: 'Spielberg', 11326: 'Silverstone', 11334: 'Spa-Francorchamps', 11342: 'Hungaroring', 11353: 'Zandvoort', 11361: 'Monza', 11369: 'Madring', 11377: 'Baku', 11731: 'Kuala Lumpur', 11388: 'Singapore', 11396: 'Austin', 11404: 'Mexico City', 11412: 'Interlagos', 11420: 'Las Vegas', 11428: 'Lusail', 11436: 'Yas Marina Circuit' };
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.f1.json.gz'))) { const o = read(path.join(dir, f)), sk = o.sk, g = k => o.api[k + '?session_key=' + sk] || [];
  const res = g('session_result'); if (!res.length) continue; const N = Math.max(...res.map(x => x.number_of_laps || 0)), dl = {}; res.forEach(x => { if (x.dnf) dl[x.driver_number] = x.number_of_laps; });
  const R = F1.build({ drivers: g('drivers'), laps: g('laps'), intervals: g('intervals'), position: g('position'), stints: g('stints'), pit: g('pit'), race_control: g('race_control'), session_result: res, team_radio: [], grid: [] }, sk), pl = F1.measurePitLoss(R);
  lane(sk, MAP[sk] || o.race, g('pit').map(p => p.lane_duration ?? p.pit_duration), pl.nGreen >= 3 ? pl.green : null);
  add(sk, MAP[sk] || o.race, N, g('stints').map(s => ({ n: s.driver_number, c: s.compound, from: s.lap_start, to: s.lap_end, age0: s.tyre_age_at_start })), [], dl); }
const out = `/* Relais secs des courses passées (OpenF1 2023-2026), généré par test/relais-modele.mjs — ne pas modifier à la main.
   [clé de course (ordre chronologique), n° de circuit, pneu, longueur en tours, 1 = fini par un arrêt / 0 = jusqu'à l'arrivée, tours de la course, tour de départ, 1 = deux pneus déjà utilisés (arrêt facultatif), dernier tour du relais] */
export const CIRCUITS = ${JSON.stringify(circuits)};
export const STINTS = ${JSON.stringify(rows)};
export const CIRCUIT_OF = ${JSON.stringify(MAP)};
/* voie des stands : [clé de course, n° de circuit, temps médian dans la voie (s), perte au stand mesurée (s) quand on a les tours] */
export const LANES = ${JSON.stringify(lanes)};
`;
fs.writeFileSync(new URL('../js/relais.js', import.meta.url), out);
console.log(rows.length, 'relais,', races.length, 'courses,', Math.round(out.length / 1024), 'Ko');
