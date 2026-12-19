/* Télécharge les courses d'une saison depuis OpenF1, au même format que le bouton « Exporter cette course pour Claude ».
   node test/telecharger.mjs <année> <dossier> [nombre max]   →  <dossier>/<course>-<session>.f1.json.gz
   Respecte la limite d'OpenF1 (3 requêtes/s, 30/min) : une requête toutes les 2,2 s ; reprend là où il s'est arrêté (fichiers existants sautés). */
import fs from 'fs'; import zlib from 'zlib'; import path from 'path';
const [year = '2026', dir = 'data', max = '99'] = process.argv.slice(2);
const API = 'https://api.openf1.org/v1/', EPS = ['drivers', 'laps', 'intervals', 'position', 'stints', 'pit', 'race_control', 'session_result', 'team_radio'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let last = 0;
async function get(q) { for (let k = 0; k < 5; k++) { const w = last + 2200 - Date.now(); if (w > 0) await sleep(w); last = Date.now();
    let r; try { r = await fetch(API + q); if (r.ok) return await r.json(); } catch (e) { console.log(`  coupure réseau sur ${q}, nouvel essai`); await sleep(5000 * (k + 1)); continue; } if (r.status === 404) return []; console.log(`  ${r.status} sur ${q}, nouvel essai`); await sleep(5000 * (k + 1)); }
  throw new Error('échec ' + q); }
const slug = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
fs.mkdirSync(dir, { recursive: true });
const sessions = (await get(`sessions?year=${year}&session_name=Race`)).filter(s => new Date(s.date_end) < new Date()).sort((a, b) => a.date_start < b.date_start ? -1 : 1);
const meetings = await get(`meetings?year=${year}`), mName = {}; meetings.forEach(m => mName[m.meeting_key] = m.meeting_name?.replace(/ Grand Prix$/, '') || m.location);
let n = 0;
for (const s of sessions) { if (n >= +max) break; const race = mName[s.meeting_key] || s.location, file = path.join(dir, `${slug(race)}-${s.session_key}.f1.json.gz`);
  if (fs.existsSync(file)) { console.log('déjà là :', file); continue; }
  console.log(`${race} (session ${s.session_key})`); const api = {};
  for (const ep of EPS) { api[`${ep}?session_key=${s.session_key}`] = await get(`${ep}?session_key=${s.session_key}`); }
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ v: 1, sk: s.session_key, mk: s.meeting_key, race, saved: new Date().toISOString(), api })));
  console.log('  →', file, Math.round(fs.statSync(file).size / 1024), 'Ko'); n++; }
