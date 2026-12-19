/* Compléments OpenF1 pour le banc des pronos :
   1) dans chaque fichier de course du dossier : météo et dépassements de la course, tours et relais des essais libres du week-end ;
   2) historique.json.gz : direction de course + classement de toutes les courses des années demandées (voitures de sécurité, abandons).
   node test/telecharger-extra.mjs <dossier> [années historiques, ex. 2023,2024,2025]
   Même rythme que telecharger.mjs (une requête toutes les 2,2 s) ; reprend où il s'est arrêté. */
import fs from 'fs'; import zlib from 'zlib'; import path from 'path';
const [dir = 'data', years = '2023,2024,2025'] = process.argv.slice(2);
const API = 'https://api.openf1.org/v1/', sleep = ms => new Promise(r => setTimeout(r, ms));
let last = 0;
async function get(q) { for (let k = 0; k < 6; k++) { const w = last + 2200 - Date.now(); if (w > 0) await sleep(w); last = Date.now();
    let r; try { r = await fetch(API + q); if (r.ok) return await r.json(); } catch (e) { console.log('  coupure réseau, nouvel essai'); await sleep(5000 * (k + 1)); continue; }
    if (r.status === 404) return []; console.log(`  ${r.status} sur ${q}, nouvel essai`); await sleep(5000 * (k + 1)); }
  throw new Error('échec ' + q); }
const read = f => JSON.parse(zlib.gunzipSync(fs.readFileSync(f))), write = (f, o) => fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(o)));

/* 1) compléments par course */
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.f1.json.gz')).sort()) { const p = path.join(dir, f), o = read(p), sk = o.sk;
  if (!o.api[`laps?session_key=${sk}`]?.length || o.extra) continue;
  console.log(o.race); const add = async q => { o.api[q] = await get(q); };
  await add(`weather?session_key=${sk}`); await add(`overtakes?session_key=${sk}`);
  const ses = await get(`sessions?meeting_key=${o.mk}`); o.fp = ses.filter(s => s.session_type === 'Practice').map(s => ({ sk: s.session_key, name: s.session_name }));
  for (const s of o.fp) { await add(`laps?session_key=${s.sk}`); await add(`stints?session_key=${s.sk}`); }
  o.extra = 1; write(p, o); console.log('  ok', o.fp.map(s => s.name).join(', ')); }

/* 2) historique : voitures de sécurité, drapeaux rouges, abandons */
const hf = path.join(dir, 'historique.json.gz'), H = fs.existsSync(hf) ? read(hf) : { races: {} };
for (const y of years.split(',')) { const ses = (await get(`sessions?year=${y}&session_name=Race`)).filter(s => new Date(s.date_end) < new Date());
  for (const s of ses) { if (H.races[s.session_key]) continue; console.log('historique', y, s.location);
    const rc = await get(`race_control?session_key=${s.session_key}`), res = await get(`session_result?session_key=${s.session_key}`);
    H.races[s.session_key] = { year: +y, circuit: s.circuit_short_name, location: s.location,
      rc: rc.map(m => ({ lap: m.lap_number, msg: m.message, cat: m.category, flag: m.flag })), res: res.map(r => ({ n: r.driver_number, pos: r.position, laps: r.number_of_laps, dnf: r.dnf, dns: r.dns, dsq: r.dsq })) };
    write(hf, H); } }
console.log('fini');
