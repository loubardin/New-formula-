/* Chargement OpenF1.
   - Mémoire : chaque réponse est gardée dans Cache Storage avec son heure d'enregistrement.
     Durées : listes de courses 1 h ; classement officiel 1 jour (pénalités tardives) ; course en cours 30 s ; le reste 60 jours.
     Hors ligne ou OpenF1 muet : la copie gardée sert même périmée.
   - Limite gratuite : au plus 3 requêtes par seconde et 30 par minute, file d'attente avec priorité.
   - Nouvelles tentatives : 429 et erreurs serveur, attente croissante (1,5 s, 3 s, 6 s, 12 s). */
export const BASE = 'https://api.openf1.org/v1/';
const MEM = 'openf1-v2';
const H = 3600e3, DAY = 24 * H;
let liveUntil = 0; /* fin estimée de la course en direct : ses réponses vieillissent vite */
export const setLive = endMs => { liveUntil = endMs; };
const ttl = path => {
  if (/^(sessions|meetings)\?/.test(path)) return H;
  if (Date.now() < liveUntil + 2 * H && !/^(drivers|meetings)/.test(path)) return 30e3;
  if (/^session_result/.test(path)) return DAY;
  return 60 * DAY;
};

/* ---------- mémoire ---------- */
async function memGet(path) {
  try { const c = await caches.open(MEM), r = await c.match(BASE + path); if (!r) return null;
    return { saved: +r.headers.get('x-saved') || 0, data: await r.json() }; } catch (e) { return null; }
}
async function memPut(path, data) {
  try { const c = await caches.open(MEM);
    await c.put(BASE + path, new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'x-saved': String(Date.now()) } })); } catch (e) {}
}
export async function memAll(filter) {
  const out = {}; try { const c = await caches.open(MEM);
    for (const k of await c.keys()) { const p = k.url.startsWith(BASE) ? k.url.slice(BASE.length) : null; if (!p || !filter(p)) continue; out[p] = await (await c.match(k)).json(); } } catch (e) {}
  return out;
}

/* ---------- limite de débit ----------
   Compteur partagé entre rechargements et onglets (localStorage) : la limite vaut pour le téléphone, pas pour la page.
   Marge de sécurité : 340 ms au moins entre deux requêtes (≤ 3 par seconde même si le réseau les regroupe), 28 par minute. */
const KEY = 'openf1-sent', GAP = 340, PER_MIN = 28;
const readSent = () => { try { return (JSON.parse(localStorage.getItem(KEY)) || []).filter(t => Date.now() - t < 60e3); } catch (e) { return mem; } };
let mem = [];
const writeSent = a => { mem = a; try { localStorage.setItem(KEY, JSON.stringify(a)); } catch (e) {} };
const queue = []; let pumping = false;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function pump() {
  if (pumping) return; pumping = true;
  while (queue.length) {
    const sent = readSent(), now = Date.now(), last = sent[sent.length - 1] || 0;
    if (sent.length >= PER_MIN) { await wait(60e3 - (now - sent[0]) + 30); continue; }
    if (now - last < GAP) { await wait(GAP - (now - last)); continue; }
    queue.sort((x, y) => x.prio - y.prio);
    const job = queue.shift(); sent.push(Date.now()); writeSent(sent); job.go();
  }
  pumping = false;
}
const slot = prio => new Promise(res => { queue.push({ prio, go: res }); pump(); });
export const stats = { net: 0, mem: 0, stale: 0, retries: 0, queued: () => queue.length, sentLastMin: () => readSent().length };

/* ---------- requête ---------- */
const inflight = new Map();
export function get(path, { prio = 5, onRetry } = {}) {
  if (inflight.has(path)) return inflight.get(path);
  const p = (async () => {
    const m = await memGet(path);
    if (m && Date.now() - m.saved < ttl(path)) { stats.mem++; return m.data; }
    let err;
    for (let k = 0; k < 5; k++) {
      if (k) { stats.retries++; onRetry && onRetry(k); await wait(1500 * 2 ** (k - 1)); }
      await slot(prio);
      try {
        const r = await fetch(BASE + path);
        if (r.ok) { const j = await r.json(); stats.net++; memPut(path, j); return j; }
        err = new Error('HTTP ' + r.status); if (r.status !== 429 && r.status < 500) break;
      } catch (e) { err = e; if (m) break; }
    }
    if (m) { stats.stale++; return m.data; }
    throw err;
  })().finally(() => inflight.delete(path));
  inflight.set(path, p); return p;
}

/* ---------- chemins ---------- */
const enc = v => encodeURIComponent(v);
export const P = {
  races: y => `sessions?year=${y}&session_name=Race`,
  meetings: y => `meetings?year=${y}`,
  of: (ep, sk) => `${ep}?session_key=${sk}`,
  gridBefore: (sk, iso) => `position?session_key=${sk}&date%3C${enc(iso)}`,
  loc: (sk, a, b) => `location?session_key=${sk}&date%3E=${enc(a)}&date%3C${enc(b)}`,
  locDriver: (sk, n, a, b) => `location?session_key=${sk}&driver_number=${n}&date%3E${enc(a)}&date%3C${enc(b)}`,
};
