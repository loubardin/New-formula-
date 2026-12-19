/* Une course : liste de la saison, chargement complet, positions GPS par tranches. */
import { get, P } from './api.js';
import F1 from './engine.js';
import { buildModel, PARAMS } from './model.js';

/* toutes les courses de la saison déjà courues, la plus récente d'abord */
export async function seasonRaces() {
  const y = new Date().getFullYear(), now = Date.now();
  let ss = (await get(P.races(y), { prio: 0 })).filter(s => !s.is_cancelled && Date.parse(s.date_start) < now);
  if (!ss.length) ss = await get(P.races(y - 1), { prio: 0 });
  const mt = await get(P.meetings(ss[0]?.year || y), { prio: 0 }).catch(() => []), MN = {};
  mt.forEach(m => { const n = (m.meeting_name || '').replace(/\s*Grand Prix$/i, '').trim(); if (n) MN[m.meeting_key] = n; });
  return ss.sort((a, b) => a.date_start < b.date_start ? 1 : -1)
    .map(s => ({ sk: s.session_key, mk: s.meeting_key, name: MN[s.meeting_key] || s.country_name || s.location, year: (s.date_start || '').slice(0, 4), start: Date.parse(s.date_start), end: Date.parse(s.date_end || s.date_start) }));
}

/* chargement : d'abord ce qui fait l'écran (tours, écarts), ensuite le reste */
export async function loadRace(sk, say = () => {}) {
  const step = async (label, ep, opt) => { say(label); return get(P.of(ep, sk), opt).catch(e => { if (opt?.must) throw e; return []; }); };
  const drivers = await step('pilotes', 'drivers', { must: true, prio: 1 });
  const laps = await step('tours', 'laps', { must: true, prio: 1 });
  const intervals = await step('écarts', 'intervals', { prio: 1 });
  const position = await step('places', 'position', { prio: 1 });
  const stints = await step('pneus', 'stints', { prio: 2 });
  const pit = await step('arrêts', 'pit', { prio: 2 });
  const race_control = await step('direction de course', 'race_control', { prio: 2 });
  const session_result = await step('classement officiel', 'session_result', { prio: 2 });
  const team_radio = await step('radios', 'team_radio', { prio: 4 });
  const weather = await step('météo', 'weather', { prio: 3 });
  const overtakes = await step('dépassements', 'overtakes', { prio: 3 });
  /* grille : dernière place de chaque voiture avant le départ */
  const first = laps.filter(l => l.lap_number === 1 && l.date_start).map(l => l.date_start).sort()[0];
  let grid = [];
  if (first) { say('grille'); const ps = await get(P.gridBefore(sk, first.replace(/\.\d+/, '')), { prio: 3 }).catch(() => []);
    const last = {}; ps.sort((a, b) => a.date < b.date ? -1 : 1).forEach(p => last[p.driver_number] = p); grid = Object.values(last); }
  const R = F1.build({ drivers, laps, intervals, position, stints, pit, race_control, session_result, team_radio, grid, weather, overtakes }, sk);
  R.raw = { drivers, laps, intervals, position, stints, pit, race_control, session_result, team_radio, weather, overtakes }; /* pour l'export */
  R.M = buildModel(R, PARAMS); /* modèle statistique (rythme, duels, usure) */
  R.E = F1.events(R);
  return R;
}

/* ---------- GPS ---------- */
export const CHS = 120; /* une requête = 2 minutes de positions de toutes les voitures (≈10 000 lignes ; au-delà OpenF1 refuse) */
export function GPS(R) {
  const iso = s => new Date(R.t0 + s * 1000).toISOString();
  const G = {}, chunks = new Map(), failed = new Map(); let outline = null, outlineP = null;
  const add = rows => { rows.forEach(r => { if (!(r.x || r.y)) return; (G[r.driver_number] ??= []).push([(Date.parse(r.date) - R.t0) / 1000, r.x, r.y]); }); };
  const sortAll = () => Object.values(G).forEach(a => a.sort((u, w) => u[0] - w[0]));
  const self = {
    G, ready: () => !!outline,
    /* tracé : un tour en drapeau vert, sans arrêt, d'une voiture de tête */
    async loadOutline() {
      if (outlineP) return outlineP;
      outlineP = (async () => {
        const cand = [];
        for (const d of R.D) for (let l = 3; l < Math.min(R.N, 20); l++) { const a = R.L[d.n]?.[l]; if (!a?.st || !a.end || R.isPitLap(d.n, l) || R.lapNeutral(d.n, l)) continue; cand.push([a.dur, d.n, a]); }
        cand.sort((x, y) => x[0] - y[0]);
        for (const [, n, a] of cand.slice(0, 3)) {
          const rows = await get(P.locDriver(R.sk, n, iso(a.st - 0.2), iso(a.end + 0.2)), { prio: 0 }).catch(() => null);
          if (rows && rows.length > 100) { outline = rows.filter(r => r.x || r.y).map(r => [r.x, r.y]); break; } }
        return outline; })();
      return outlineP;
    },
    get outline() { return outline; },
    /* tranche k : [k·CHS, (k+1)·CHS[ */
    async chunk(k, prio = 3) {
      if (k < -1 || k * CHS > R.TEND + CHS) return;
      if (chunks.has(k)) return chunks.get(k);
      /* après un échec, pas de nouvel essai avant 20 s (sinon une requête à chaque image) */
      if (failed.has(k) && Date.now() - failed.get(k) < 20e3) return false;
      const p = get(P.loc(R.sk, iso(k * CHS), iso((k + 1) * CHS)), { prio }).then(rows => { if (!rows.length) throw new Error('vide'); add(rows); sortAll(); failed.delete(k); self.err = null; return true; })
        .catch(e => { chunks.delete(k); failed.set(k, Date.now()); self.err = e.message; return false; });
      chunks.set(k, p); return p;
    },
    /* ce qu'il faut autour de T : la tranche courante d'abord, puis les suivantes (lecture) */
    want(T) { const k = Math.floor(T / CHS); self.chunk(k, 1); if (T - k * CHS > CHS - 60) self.chunk(k + 1, 2); if (T - k * CHS < 10) self.chunk(k - 1, 2); },
    have: T => { const k = Math.floor(T / CHS); return chunks.has(k); },
    err: null,
    /* position à T, interpolée entre deux mesures ; jamais plus vieille que 3 s */
    at(n, T) { const a = G[n]; if (!a || !a.length || a[0][0] > T) return null; let lo = 0, hi = a.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m][0] <= T) lo = m; else hi = m - 1; }
      const p = a[lo], w = a[lo + 1]; if (T - p[0] > 3) return null;
      if (w && w[0] - p[0] < 3) { const f = (T - p[0]) / (w[0] - p[0]); return [p[1] + (w[1] - p[1]) * f, p[2] + (w[2] - p[2]) * f]; } return [p[1], p[2]]; },
    loadAll: async (onEach) => { const n = Math.ceil(R.TEND / CHS); for (let k = 0; k <= n; k++) { await self.chunk(k, 6); onEach && onEach(k, n); } },
  };
  return self;
}
