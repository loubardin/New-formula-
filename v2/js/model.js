/* Modèle statistique de la course — causal : ce qui est connu à l'instant T n'utilise que des données d'avant T.

   Unité d'observation : un secteur bouclé (≈ toutes les 30 s par voiture).
   Temps d'un secteur k du tour l, pour un pilote dans son relais :
       y = base_k + w_k · b · (l − l0)      ← modèle du relais (base du pilote + dérive : usure − carburant)
         + c_k(t)                           ← effet commun du moment (vent, piste, drapeaux), mesuré sur tout le peloton
         + w_k · u(t)                       ← écart du moment, en s/tour : ce qu'on cherche
         + ε                                ← bruit propre du pilote sur ce secteur (σ_k)
   w_k = part du secteur dans le tour. u suit une marche aléatoire, estimée par un filtre de Kalman (valeur + variance).
   Un secteur trop loin de l'attendu (> OUT écarts-types) est marqué « incident » et n'est pas utilisé.

   Paires (duels) : écart mesuré au passage de la même ligne de secteur, pente robuste sur les dernières lignes. */

const median = a => { const b = a.filter(Number.isFinite).sort((x, y) => x - y), m = b.length >> 1;
  return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
const theilSen = pts => { const s = []; for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) if (pts[j][0] !== pts[i][0]) s.push((pts[j][1] - pts[i][1]) / (pts[j][0] - pts[i][0]));
  const b = s.length ? median(s) : 0; return { b, a: median(pts.map(p => p[1] - b * p[0])) }; };
const Phi = z => 0.5 * (1 + Math.tanh(0.7978845608 * (z + 0.044715 * z * z * z))); /* loi normale (approx.) */

/* réglages : valeurs par défaut, remplacées par celles trouvées sur la 1re moitié de course (voir test/valider.mjs) */
export const PARAMS = { Q: 0.1, OUT: 3, WIN_C: 240, LINES: 9, W_RATE: 0.4, W_PACE: 0.2, /* réglés sur la 1re moitié d'Abu Dhabi 2026 (test/valider.mjs) */
  SIG0: [0.06, 0.09, 0.10], PRIOR_N: 3, MIN_LAPS: 3, TIE: 0.25, SURE: 0.9 };

export function buildModel(R, P = PARAMS) {
  const D = R.D, L = R.L, ok = Number.isFinite;
  /* ---------- passages aux lignes de secteur (fins de secteur), robustes à un secteur manquant ---------- */
  const CROSS = {}; /* n → { 'l:k': t } */
  const EV = [];
  for (const d of D) { const a = L[d.n] || [], X = CROSS[d.n] = {};
    for (let l = 1; l < a.length; l++) { const x = a[l]; if (!x || x.st == null) continue; const [s1, s2, s3] = x.s;
      const e3 = x.end, e2 = ok(s3) && e3 != null ? e3 - s3 : ok(s1) && ok(s2) ? x.st + s1 + s2 : null, e1 = ok(s1) ? x.st + s1 : ok(s2) && e2 != null ? e2 - s2 : null;
      [e1, e2, e3].forEach((e, k) => { if (e == null) return; X[l + ':' + k] = e; if (ok(x.s[k])) EV.push({ t: e, n: d.n, l, k, y: x.s[k] }); }); } }
  EV.sort((p, q) => p.t - q.t);

  /* ---------- tours exploitables pour le modèle du relais ---------- */
  const pitsBefore = (n, t) => (R.PIT[n] || []).filter(p => p.out <= t);
  const usable = (n, l) => { const x = L[n]?.[l]; return x && ok(x.dur) && l >= 2 && !R.isPitLap(n, l) && !R.lapNeutral(n, l); };

  /* ---------- état par pilote ---------- */
  const S = {}; D.forEach(d => S[d.n] = { stint: -1, l0: 2, fit: null, u: 0, P: 0.09, hist: [], laps: [] });
  const recent = [[], [], []]; /* résidus récents par secteur, pour l'effet commun */

  function refit(n, s, uptoLap) { /* modèle du relais sur les tours propres ≤ uptoLap */
    const laps = []; for (let l = s.l0; l <= uptoLap; l++) if (usable(n, l) && L[n][l].s.every(ok)) laps.push(l);
    if (laps.length < P.MIN_LAPS) { s.fit = null; return; }
    const pts = laps.map(l => [l, L[n][l].dur]); const ts = laps.length >= 4 ? theilSen(pts) : { b: 0, a: median(pts.map(p => p[1])) };
    const b0 = [0, 1, 2].map(k => median(laps.map(l => L[n][l].s[k]))), tot = b0[0] + b0[1] + b0[2], w = b0.map(v => v / tot);
    const base = [0, 1, 2].map(k => median(laps.map(l => L[n][l].s[k] - w[k] * ts.b * (l - s.l0))));
    const sig = [0, 1, 2].map(k => { const r = laps.map(l => L[n][l].s[k] - base[k] - w[k] * ts.b * (l - s.l0)), m = median(r), own = Math.max(.015, 1.4826 * median(r.map(v => Math.abs(v - m))));
      const nn = laps.length; return Math.sqrt((nn * own * own + P.PRIOR_N * P.SIG0[k] ** 2) / (nn + P.PRIOR_N)); });
    /* incertitude de la pente : dispersion des pentes de paires (approx.) */
    let bSE = null; if (laps.length >= 5) { const res = pts.map(p => p[1] - ts.a - ts.b * p[0]), sr = 1.4826 * median(res.map(Math.abs)), mx = median(laps), sxx = laps.reduce((u, l) => u + (l - mx) ** 2, 0); bSE = sxx > 0 ? sr / Math.sqrt(sxx) : null; }
    s.fit = { base, w, b: ts.b, bSE, sig, n: laps.length, laps, upto: uptoLap };
  }
  const expect = (s, l, k) => s.fit.base[k] + s.fit.w[k] * s.fit.b * (l - s.l0);
  const lapExp = (s, l) => s.fit.base[0] + s.fit.base[1] + s.fit.base[2] + s.fit.b * (l - s.l0);

  /* ---------- passage dans le temps ----------
     Suivi PAR SECTEUR (niveau du moment de chaque secteur, filtre de Kalman « niveau local » qui dérive avec le relais).
     « Même secteur au tour d'avant » et « médiane des tours d'avant » en sont des cas particuliers (Q grand / Q petit) :
     le réglage de Q sur la 1re moitié choisit le bon compromis au lieu de le décider à l'œil. */
  for (const e of EV) { const s = S[e.n];
    const pits = pitsBefore(e.n, e.t), st = pits.length;
    if (st !== s.stint) { s.stint = st; s.l0 = st ? pits[st - 1].lap + 2 : 2; s.fit = null; s.lev = null; }
    if (!s.fit || s.fit.upto < e.l - 1) refit(e.n, s, e.l - 1);
    if (!s.fit || R.lapNeutral(e.n, e.l) || R.isPitLap(e.n, e.l) || e.l < s.l0) { s.hist.push({ t: e.t, l: e.l, k: e.k, ready: false }); continue; }
    if (!s.lev) { /* départ du suivi : niveaux = dernier tour propre du relais */ const last = s.fit.laps[s.fit.laps.length - 1];
      s.lev = [0, 1, 2].map(k => L[e.n][last].s[k]); s.levLap = [last, last, last]; s.Pk = s.fit.sig.map(v => v * v); }
    const k = e.k, w = s.fit.w[k];
    /* effet commun du moment sur ce secteur (autres pilotes, fenêtre WIN_C) */
    const rc = recent[k].filter(r => e.t - r.t < P.WIN_C && r.n !== e.n), c = rc.length >= 5 ? median(rc.map(r => r.r)) : 0;
    /* prédiction : le niveau dérive avec le relais depuis son dernier passage, et peut bouger (Q par tour écoulé) */
    const dl = Math.max(1, e.l - s.levLap[k]), lev = s.lev[k] + w * s.fit.b * dl, Pk = s.Pk[k] + P.Q * w * w * dl;
    const pred = lev + c, Rk = s.fit.sig[k] ** 2, innov = e.y - pred, out = Math.abs(innov) > P.OUT * Math.sqrt(Pk + Rk);
    if (!out) { const K = Pk / (Pk + Rk); s.lev[k] = lev + K * innov; s.Pk[k] = Pk * (1 - K); recent[k].push({ t: e.t, n: e.n, r: innov }); if (recent[k].length > 200) recent[k].splice(0, 50); }
    else { s.lev[k] = lev; s.Pk[k] = Pk; }
    s.levLap[k] = e.l;
    /* rythme du moment (tour complet) = somme des niveaux ramenés au tour en cours ; écart au modèle du relais = u */
    const lapNow = [0, 1, 2].reduce((u, j) => u + s.lev[j] + s.fit.w[j] * s.fit.b * (e.l - s.levLap[j]), 0), le = lapExp(s, e.l);
    const P_u = s.Pk.reduce((u, v) => u + v, 0);
    s.hist.push({ t: e.t, l: e.l, k, ready: true, u: lapNow - le, P: P_u, out, y: e.y, pred, c, lapNow, lapExp: le, b: s.fit.b, bSE: s.fit.bSE, nLaps: s.fit.n, l0: s.l0, sec: [0, 1, 2].map(j => s.lev[j] - expect(s, s.levLap[j], j)) }); }

  /* ---------- lecture à l'instant T ---------- */
  const lastIdx = (a, T) => { let lo = 0, hi = a.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m].t <= T) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
  function pace(n, T) { const h = S[n]?.hist || []; let i = lastIdx(h, T); if (i < 0) return null;
    /* tour d'entrée au stand, secteur neutralisé… : on garde le dernier rythme connu s'il date de moins de 150 s */
    let j = i; while (j >= 0 && !h[j].ready && T - h[j].t < 150) j--; if (j < 0 || !h[j].ready || T - h[j].t > 150) return { ready: false };
    if ((R.PIT[n] || []).some(p => p.out > h[j].t && p.out <= T)) return { ready: false }; /* jamais à travers un arrêt : nouveau relais = nouveau rythme */
    i = j; const x = h[i];
    const sd = Math.sqrt(x.P);
    /* derniers secteurs marqués incident (≤ 1 tour) */
    let inc = 0; for (let j = i; j >= 0 && j > i - 3; j--) if (h[j].out) inc++;
    return { ready: true, u: x.u, sd, sec: x.sec, pFaster: Phi((-P.TIE - x.u) / sd), pSlower: Phi((x.u - P.TIE) / sd), lapNow: x.lapNow, lapExp: x.lapExp, b: x.b, bSE: x.bSE, nLaps: x.nLaps, l0: x.l0, incidents: inc, at: x.t }; }

  /* usure : pente du relais et pente récente (5 derniers tours propres) → décrochage */
  function wear(n, T) { const p = pace(n, T); if (!p?.ready) return null; const laps = []; const h = S[n].hist, i = lastIdx(h, T); const upto = h[i].l - 1;
    for (let l = p.l0; l <= upto; l++) if (usable(n, l)) laps.push([l, L[n][l].dur]);
    if (laps.length < 6) return { b: p.b, bSE: p.bSE, n: laps.length };
    const rec = theilSen(laps.slice(-5)), all = theilSen(laps.slice(0, -2));
    return { b: p.b, bSE: p.bSE, n: laps.length, recent: rec.b, drop: rec.b - all.b }; }

  /* duel : écart au passage des mêmes lignes de secteur entre B (derrière) et A (devant) */
  /* passages de chaque pilote triés par heure, une fois pour toutes (le calcul des duels est appelé à chaque image) */
  const CK = {}; for (const n in CROSS) CK[n] = Object.keys(CROSS[n]).sort((p, q) => CROSS[n][p] - CROSS[n][q]);
  function duel(nB, nA, T, lines = 6) { const XB = CROSS[nB], XA = CROSS[nA], K = CK[nB]; if (!XB || !XA) return null;
    let i = K.length - 1; while (i >= 0 && XB[K[i]] > T) i--;
    const keys = []; for (; i >= 0 && keys.length < lines + 3; i--) { const key = K[i]; if (XA[key] != null && XA[key] <= XB[key]) keys.unshift(key); else if (keys.length) break; }
    if (!keys.length) return null; const pts = [];
    for (const key of keys.slice(-lines)) { const [l, k] = key.split(':').map(Number); const idx = l * 3 + k;
      const bad = R.isPitLap(nB, l) || R.isPitLap(nA, l) || R.lapNeutral(nB, l); if (!bad) pts.push([idx, XB[key] - XA[key], XB[key]]); }
    const last = keys[keys.length - 1], gap = XB[last] - XA[last];
    if (pts.length < 4) return { gap, rate: null };
    const ts = theilSen(pts.map(p => [p[0], p[1]])), res = pts.map(p => p[1] - ts.a - ts.b * p[0]), sr = 1.4826 * median(res.map(Math.abs)) || .05;
    const mx = pts.reduce((u, p) => u + p[0], 0) / pts.length, sxx = pts.reduce((u, p) => u + (p[0] - mx) ** 2, 0);
    return { gap, rate: ts.b * 3, rateSE: sr / Math.sqrt(sxx) * 3, lines: pts.length, at: XB[last] }; }

  const gapAtLine = (nB, nA, key) => CROSS[nB]?.[key] != null && CROSS[nA]?.[key] != null ? CROSS[nB][key] - CROSS[nA][key] : null;
  return { S, CROSS, EV, pace, wear, duel, gapAtLine, P };
}

export { median, theilSen, Phi };
