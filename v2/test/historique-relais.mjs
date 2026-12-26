/* Ajoute à historique.json.gz les relais (stints) et arrêts (pit) de chaque course passée : base du modèle d'arrêts.
   node test/historique-relais.mjs <dossier> */
import fs from 'fs'; import zlib from 'zlib'; import path from 'path';
const dir = process.argv[2] || 'data', API = 'https://api.openf1.org/v1/', sleep = ms => new Promise(r => setTimeout(r, ms));
let last = 0;
async function get(q) { for (let k = 0; k < 6; k++) { const w = last + 2200 - Date.now(); if (w > 0) await sleep(w); last = Date.now();
    let r; try { r = await fetch(API + q); if (r.ok) return await r.json(); } catch (e) { await sleep(5000 * (k + 1)); continue; } if (r.status === 404) return []; await sleep(5000 * (k + 1)); } throw new Error('échec ' + q); }
const hf = path.join(dir, 'historique.json.gz'), H = JSON.parse(zlib.gunzipSync(fs.readFileSync(hf)));
for (const [sk, r] of Object.entries(H.races)) { if (r.stints) continue; console.log(r.year, r.location);
  r.stints = (await get(`stints?session_key=${sk}`)).map(s => ({ n: s.driver_number, c: s.compound, from: s.lap_start, to: s.lap_end, age0: s.tyre_age_at_start }));
  r.pit = (await get(`pit?session_key=${sk}`)).map(p => ({ n: p.driver_number, lap: p.lap_number, dur: p.pit_duration ?? p.lane_duration }));
  fs.writeFileSync(hf, zlib.gzipSync(JSON.stringify(H))); }
console.log('fini');
