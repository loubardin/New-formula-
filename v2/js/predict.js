/* % de victoire : simulation de la fin de course, uniquement avec ce que la course a déjà mesuré à l'instant T.
   Rien d'inventé : ni voiture de sécurité, ni abandon, ni valeur « a priori ». Si une mesure manque, pas de % (on dit laquelle).
   Une neutralisation, un arrêt, un incident : la simulation repart de l'état réel au tour suivant, le % se met à jour.

   Mesuré dans la course :
   - temps au tour = niveau du pilote + écart du pneu + pente du pneu × âge (voir fitPace) ; dispersion d'un tour à l'autre ;
   - durées des relais terminés, par pneu ; plus long relais vu (terminé ou en cours) ;
   - dépassements en piste : nombre de passages entre voisins / nombre de tours passés à moins d'1 s derrière ;
     écart typique quand le suivant reste derrière ;
   - perte au stand (arrêts de la course).
   Règle du règlement : 2 types de pneus secs obligatoires. */
import F1 from './engine.js';
import { penalties } from './trends.js';

export const PP = { NSIM: 400, NEAR: 1.0, MIN_NEAR: 10, MIN_OBS: 30 };

const med = v => { const w = v.filter(Number.isFinite).sort((a, b) => a - b); return w.length ? w[w.length >> 1] : null; };
const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = r => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const DRY = ['S', 'M', 'H'], NAME = { S: 'tendres', M: 'mediums', H: 'durs' };

/* résolution d'un petit système linéaire (Gauss avec pivot) */
function solve(A, b) { const n = b.length; for (let i = 0; i < n; i++) { let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]]; const d = A[i][i] || 1e-9;
    for (let k = i + 1; k < n; k++) { const f = A[k][i] / d; if (!f) continue; for (let j = i; j < n; j++) A[k][j] -= f * A[i][j]; b[k] -= f * b[i]; } }
  const x = Array(n).fill(0); for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let j = i + 1; j < n; j++) s -= A[i][j] * x[j]; x[i] = s / (A[i][i] || 1e-9); } return x; }

/* ce qu'on sait à T de chaque pilote */
function snapshot(R, T) {
  const cars = [];
  for (const d of R.D) { const L = R.L[d.n] || []; let done = 0; while (done + 1 < L.length && L[done + 1]?.end != null && L[done + 1].end <= T) done++;
    if (!done) continue; const res = R.result[d.n];
    /* abandon : plus aucun tour bouclé depuis 3 minutes alors que la course continue */
    const lastEnd = L[done].end; if (T - lastEnd > 180 && done < R.N) continue;
    const pitsDone = (R.PIT[d.n] || []).filter(p => p.inn <= T);
    /* relais connu à T : celui du dernier tour bouclé, ou le suivant si l'arrêt est déjà commencé */
    const lapKnown = pitsDone.some(p => p.lap >= done) ? done + 1 : done;
    const sts = (R.ST[d.n] || []).filter(s => s.from <= lapKnown), st = sts[sts.length - 1] || null;
    const used = new Set(sts.map(s => s.c));
    cars.push({ n: d.n, d, done, t: lastEnd, c: st?.c || 'M', from: st?.from || 1, age0: st?.age0 || 0,
      pitNow: pitsDone.some(p => p.lap >= done), pits: pitsDone.length, used, mustStop: used.size < 2 && DRY.includes(st?.c),
      res });
  }
  /* voitures qui n'ont pas encore repassé la ligne que le leader vient de franchir : leur passage est déduit de leur écart
     en direct (sinon un tour neutralisé déjà en partie couru serait simulé comme un tour normal) */
  const lead = Math.max(...cars.map(c => c.done)), lineT = Math.min(...cars.filter(c => c.done === lead).map(c => c.t));
  for (const c of cars) if (c.done === lead - 1 && !c.pitNow) { const g = F1.gapAt(R, c.n, T); if (typeof g === 'number' && g >= 0 && lineT + g > c.t) c.fixNext = lineT + g; }
  return cars;
}

/* temps au tour, mesuré sans modèle a priori :
   - pente de chaque pneu = médiane des pentes (Theil-Sen) des relais déjà courus sur ce pneu (usure et carburant mêlés, tels qu'observés) ;
   - écart entre pneus = mesuré sur les arrêts de la course : rythme juste après − juste avant, corrigé des pentes ;
   - niveau du pilote = ses 3 derniers tours propres, ramenés à pneu neuf.
   temps(tour) = niveau + écart du pneu + pente du pneu × âge */
const theil = pts => { const sl = []; for (let i = 0; i < pts.length; i++) for (let k = i + 1; k < pts.length; k++) if (pts[k][0] !== pts[i][0]) sl.push((pts[k][1] - pts[i][1]) / (pts[k][0] - pts[i][0])); return med(sl); };
function fitPace(R, T, cars, P) {
  const okLap = (n, l) => { const a = R.L[n]?.[l]; return a && l > 1 && Number.isFinite(a.dur) && a.end <= T && !a.out && !R.isPitLap(n, l) && !R.lapNeutral(n, l); };
  const stintOf = (n, l) => (R.ST[n] || []).filter(s => s.from <= l).pop();
  /* relais (pilote × pneu) avec leurs tours propres */
  const runs = [];
  for (const c of cars) { const sts = (R.ST[c.n] || []).filter(s => s.from <= c.done);
    sts.forEach((st, i) => { if (!DRY.includes(st.c)) return; const to = Math.min(c.done, (sts[i + 1]?.from ?? 1e9) - 1), pts = [];
      for (let l = st.from; l <= to; l++) if (okLap(c.n, l)) pts.push([st.age0 + (l - st.from), R.L[c.n][l].dur, l]);
      if (pts.length) { const m = med(pts.map(p => p[1])); runs.push({ n: c.n, c: st.c, pts: pts.filter(p => p[1] < m + 2), from: st.from, age0: st.age0 }); } }); }
  const slope = {}, nSl = {};
  const se = v => v.length >= 2 ? 1.25 * 1.48 * med(v.map(x => Math.abs(x - med(v)))) / Math.sqrt(v.length) : null; /* erreur-type de la médiane */
  const slopeSE = {};
  DRY.forEach(c => { const v = runs.filter(r => r.c === c && r.pts.length >= 5).map(r => theil(r.pts)); nSl[c] = v.length; if (v.length >= 2) { slope[c] = med(v); slopeSE[c] = se(v); } });
  /* dispersion d'un tour : écarts à la droite de chaque relais */
  const res = []; runs.forEach(r => { const s = slope[r.c]; if (s == null || r.pts.length < 3) return; const b = med(r.pts.map(p => p[1] - s * p[0])); r.pts.forEach(p => res.push(Math.abs(p[1] - s * p[0] - b))); });
  const sig = res.length >= P.MIN_OBS ? Math.max(0.1, 1.48 * med(res)) : null;
  /* écarts entre pneus, mesurés sur les arrêts */
  const pair = {};
  for (const c of cars) for (const p of (R.PIT[c.n] || []).filter(p => p.out <= T)) {
    const before = [], after = []; for (let l = p.lap; l > p.lap - 4 && l > 1; l--) if (okLap(c.n, l)) before.push(l); for (let l = p.lap + 2; l < p.lap + 6; l++) if (okLap(c.n, l)) after.push(l);
    if (before.length < 2 || after.length < 2) continue; const s1 = stintOf(c.n, before[0]), s2 = stintOf(c.n, after[0]); if (!s1 || !s2 || s1 === s2 || slope[s1.c] == null || slope[s2.c] == null) continue;
    const adj = (l, st) => R.L[c.n][l].dur - slope[st.c] * (st.age0 + l - st.from);
    const d = med(after.slice(0, 3).map(l => adj(l, s2))) - med(before.slice(0, 3).map(l => adj(l, s1)));
    (pair[s1.c + s2.c] ??= []).push(d); }
  const off = {}, offSE = {}; const ref = slope.M != null ? 'M' : DRY.find(c => slope[c] != null); if (ref) { off[ref] = 0; offSE[ref] = 0; }
  for (let it = 0; it < 3; it++) for (const k in pair) { const [a, b] = k.split(''), v = med(pair[k]), e = se(pair[k]) ?? 0.5;
    if (off[a] != null && off[b] == null) { off[b] = off[a] + v; offSE[b] = Math.hypot(offSE[a], e); } else if (off[b] != null && off[a] == null) { off[a] = off[b] - v; offSE[a] = Math.hypot(offSE[b], e); } }
  /* niveau du pilote : 3 derniers tours propres de son relais actuel, ramenés à pneu neuf de référence */
  const base = {};
  const approx = {}, baseK = {};
  for (const c of cars) { const sts = (R.ST[c.n] || []).filter(x => x.from <= c.done).reverse();
    /* relais actuel d'abord ; s'il a moins de 2 tours propres (arrêt récent), le relais précédent */
    for (const st of sts) { const to = sts[sts.indexOf(st) - 1]?.from - 1 || c.done, v = [];
      if (slope[st.c] == null || off[st.c] == null) continue;
      for (let l = Math.min(to, c.done); l >= st.from && v.length < 3; l--) if (okLap(c.n, l)) v.push(R.L[c.n][l].dur - slope[st.c] * (st.age0 + l - st.from) - off[st.c]);
      if (v.length >= 2) { base[c.n] = med(v); baseK[c.n] = v.length; if (st !== sts[0]) approx[c.n] = 'niveau pris sur son relais précédent'; break; } }
    /* pneu non mesuré : son rythme récent, gardé constant jusqu'à son arrêt (signalé) */
    if (base[c.n] == null) { const v = []; for (let l = c.done; l > 1 && v.length < 3; l--) if (okLap(c.n, l)) v.push(R.L[c.n][l].dur);
      if (v.length >= 2) { base[c.n] = med(v); baseK[c.n] = v.length; approx[c.n] = 'pneu pas encore mesuré : rythme récent gardé constant'; } } }
  /* décrochage : ses 3 derniers tours propres perdent plus que la pente mesurée du pneu ne l'explique (comparés aux 5 d'avant) ;
     retenu si l'écart dépasse 2,5 erreurs-types et 0,3 s. La simulation prolonge alors cette perte supplémentaire jusqu'à son arrêt. */
  const drop = {};
  if (sig) for (const c of cars) { const run = runs.filter(r => r.n === c.n).pop(); if (!run || slope[run.c] == null) continue;
    const pts = run.pts.filter(p => p[2] <= c.done); if (pts.length < 8 || pts[pts.length - 1][2] < c.done - 2) continue;
    const l3 = pts.slice(-3), p5 = pts.slice(-8, -3), mu = (v, k) => v.reduce((a, p) => a + p[k], 0) / v.length;
    const d = mu(l3, 1) - mu(p5, 1) - slope[run.c] * (mu(l3, 0) - mu(p5, 0)), e = sig * Math.sqrt(1 / 3 + 1 / 5);
    if (d > 2.5 * e && d > 0.3) drop[c.n] = { loss: d, perLap: d / Math.max(1, mu(l3, 0) - mu(p5, 0)), c: run.c }; }
  const seen = DRY.filter(c => slope[c] != null && off[c] != null);
  return { base, baseK, approx, drop, off, offSE, slope, slopeSE, sig, seen, nSl, pairs: Object.fromEntries(Object.entries(pair).map(([k, v]) => [k, v.length])) };
}

/* relais : durées des relais terminés par un arrêt avant T ; plus long relais vu (terminé ou en cours) */
function stints(R, T, cars) {
  const done = { S: [], M: [], H: [] }, longest = { S: 0, M: 0, H: 0 };
  for (const d of R.D) { const sts = R.ST[d.n] || [], pits = (R.PIT[d.n] || []).filter(p => p.out <= T);
    sts.forEach((s, i) => { const nx = sts[i + 1]; if (!nx || !DRY.includes(s.c) || !pits.some(p => p.lap === nx.from - 1)) return;
      const len = s.age0 + (nx.from - s.from); done[s.c].push(len); longest[s.c] = Math.max(longest[s.c], len); }); }
  cars.forEach(c => { if (DRY.includes(c.c)) longest[c.c] = Math.max(longest[c.c], c.age0 + (c.done - c.from + 1)); });
  return { done, longest };
}

/* dépassements en piste entre voisins, tour par tour (sans arrêt ni neutralisation dans les deux tours concernés) */
function passing(R, T, P) {
  let near = 0, pass = 0; const hold = [];
  const ends = l => R.D.map(d => ({ n: d.n, e: R.L[d.n]?.[l]?.end })).filter(x => x.e != null && x.e <= T).sort((a, b) => a.e - b.e);
  const ok = (n, l) => !R.isPitLap(n, l) && !R.isPitLap(n, l - 1) && !R.lapNeutral(n, l) && !R.L[n]?.[l]?.out;
  for (let l = 3; ; l++) { const prev = ends(l - 1), cur = ends(l); if (!cur.length) break; const rk = {}; cur.forEach((x, i) => rk[x.n] = i);
    for (let i = 1; i < prev.length; i++) { const A = prev[i - 1], B = prev[i]; if (B.e - A.e > P.NEAR || rk[A.n] == null || rk[B.n] == null || !ok(A.n, l) || !ok(B.n, l)) continue;
      near++; if (rk[B.n] < rk[A.n]) pass++; else { const g = R.L[B.n][l].end - R.L[A.n][l].end; if (g > 0 && g < 2) hold.push(g); } } }
  return { near, pass, p: near ? pass / near : null, hold: med(hold) };
}

export function predict(R, T, opt = {}) {
  const P = { ...PP, ...opt }, N = R.N, cars = snapshot(R, T);
  if (cars.length < 2) return null;
  const leadDone = Math.max(...cars.map(c => c.done)); if (leadDone >= N) return { over: true, lap: leadDone };
  cars.forEach(c => c.age = c.age0 + (c.done - c.from)); /* âge au dernier tour bouclé */
  const M = fitPace(R, T, cars, P), ST = stints(R, T, cars), PS = passing(R, T, P);
  R.pitLoss ??= F1.measurePitLoss(R);
  const nStops = Object.values(R.PIT).flat().filter(p => p.out <= T).length;
  const loss = nStops >= 3 && Number.isFinite(R.pitLoss?.green) ? R.pitLoss.green : null;
  /* ce qui manque pour simuler honnêtement */
  const missing = [];
  if (!M.sig) missing.push('pas assez de tours propres pour mesurer les rythmes');
  if (M.sig && !M.seen.length) missing.push('aucun pneu mesuré (il faut 2 relais de 5 tours et un arrêt)');
  else if (M.sig && cars.filter(c => M.base[c.n] == null).length > cars.length / 4) missing.push('trop de pilotes sans 2 tours propres récents');
  if (PS.near < P.MIN_NEAR) missing.push(`dépassements : ${PS.near} tour${PS.near > 1 ? 's' : ''} à moins d'1 s observé${PS.near > 1 ? 's' : ''} (il en faut ${P.MIN_NEAR})`);
  if (loss == null) missing.push('perte au stand : moins de 3 arrêts observés');
  const known = c => M.seen.includes(c) && ST.done[c].length > 0; /* pneu mesuré : rythme + au moins un relais terminé */
  const allDone = DRY.flatMap(c => ST.done[c]);
  if (!allDone.length) missing.push('aucun relais terminé : on ne sait pas encore quand ils s\'arrêtent');
  if (cars.some(c => c.mustStop) && M.seen.length < 2) missing.push('un seul type de pneu couru : rythme du pneu suivant inconnu');
  /* pilote sur un pneu dont aucun relais n'est encore terminé : durée prise parmi les relais terminés tous pneus confondus (signalé) */
  const assumed = new Set(cars.filter(c => DRY.includes(c.c) && !ST.done[c.c]?.length).map(c => c.n));
  if (missing.length) return { lap: leadDone, N, missing: [...new Set(missing)], model: M, pass: PS, loss };

  const PEN = penalties(R, T);
  const nC = cars.length, pos = cars.map(() => new Float64Array(nC + 1)), win = new Float64Array(nC);
  const order0 = cars.map((c, i) => i).sort((a, b) => (cars[b].done - cars[a].done) || (cars[a].t - cars[b].t));
  const r = rng((opt.seed ?? 1) * 7919 + leadDone * 104729);
  const lapPace = (i, j, c, age, db, dsl, dof) => { const b = M.base[cars[i].n]; if (b == null) return null; return M.seen.includes(c) ? b + db[i] + M.off[c] + dof[c] + (M.slope[c] + dsl[c]) * age : b + db[i]; };
  /* pneu suivant : parmi les pneus dont le rythme est mesuré, le plus tendre dont on a déjà vu un relais assez long pour finir ; type différent si obligatoire */
  const nextComp = (used, cur, rem) => { const cand = DRY.filter(c => M.seen.includes(c) && (used.size >= 2 || c !== cur)); if (!cand.length) return null;
    return cand.find(c => ST.longest[c] >= rem) || cand.reduce((a, b) => ST.longest[b] > ST.longest[a] ? b : a); };
  /* âge visé pour l'arrêt : tiré parmi les relais terminés sur ce pneu (au-delà de l'âge actuel si possible) */
  /* pneu sans relais terminé : aucune durée mesurée → arrêt tiré uniformément dans la fenêtre permise par le règlement
     (entre maintenant et l'avant-dernier tour) : pas de durée inventée, seulement l'ignorance déclarée */
  const target = x => { if (!ST.done[x.c]?.length) { const j = x.lap + 1, hi = x.age + Math.max(1, N - j - 1); return x.used.size < 2 ? x.age + 1 + Math.floor(r() * (hi - x.age)) : Infinity; }
    const v = ST.done[x.c]; const later = v.filter(L => L > x.age); const pool = later.length ? later : v; return pool.length ? pool[Math.floor(r() * pool.length)] : Infinity; };
  const wantStop = (x, j) => { const rem = N - j + 1; if (rem <= 1) return false; const must = x.used.size < 2;
    if (x.age + 1 < x.tg) return false;
    if (must) return nextComp(x.used, x.c, rem) != null;
    /* pas obligatoire : seulement si son pneu dépasserait le plus long relais déjà vu sur ce pneu avant l'arrivée */
    if (x.age + rem <= ST.longest[x.c]) return false; return nextComp(x.used, x.c, rem) != null; };

  for (let s = 0; s < P.NSIM; s++) {
    const S = cars.map(c => ({ lap: c.done, t: c.t, c: c.c, age: c.pitNow ? -1 : c.age, used: new Set(c.used), pitNow: c.pitNow, fixNext: c.fixNext, tg: 0 }));
    S.forEach(x => x.tg = target(x));
    /* incertitude des mesures (pas inventée : erreur-type de chaque mesure) : niveau sur k tours, pentes et écarts de pneus */
    const db = cars.map(c => M.baseK[c.n] ? gauss(r) * 1.25 * M.sig / Math.sqrt(M.baseK[c.n]) : 0);
    const dsl = {}, dof = {}; M.seen.forEach(c => { dsl[c] = gauss(r) * (M.slopeSE[c] || 0); dof[c] = gauss(r) * (M.offSE[c] || 0); });
    for (let j = Math.min(...S.map(x => x.lap)) + 1; j <= N; j++) {
      const act = []; S.forEach((x, i) => { if (x.lap === j - 1) act.push(i); }); if (!act.length) continue;
      act.sort((a, b) => S[a].t - S[b].t);
      const tt = {};
      for (const i of act) { const x = S[i]; let pit = false;
        if (x.pitNow) { pit = true; x.pitNow = false; }
        else if (!x.fixNext && wantStop(x, j)) { /* tour déjà presque fini (passage déduit de l'écart en direct) : pas d'arrêt possible */ pit = true; const nc = nextComp(x.used, x.c, N - j + 1); x.c = nc; x.used.add(nc); x.age = -1; }
        x.age += 1;
        let lt = (lapPace(i, j, x.c, x.age, db, dsl, dof) ?? 120) + gauss(r) * M.sig;
        if (!x.stopped && !pit && M.drop[cars[i].n]) lt += M.drop[cars[i].n].perLap * (x.age - cars[i].age);
        if (x.fixNext) { lt = Math.max(x.fixNext - x.t, T - x.t) + gauss(r) * 0.1; x.fixNext = null; }
        else if (pit) lt += loss;
        if (pit) { x.tg = target(x); x.stopped = true; }
        tt[i] = lt; x.pitLap = pit; }
      /* dans l'ordre du passage précédent : à moins d'1 s derrière et plus rapide, il passe avec la fréquence mesurée, sinon reste derrière */
      let prev = null;
      for (const i of act) { const x = S[i]; let t = x.t + tt[i];
        if (prev != null) { const a = S[prev];
          if (x.t - a.tPrev <= P.NEAR && !x.pitLap && !a.pitLap && t < a.t && r() >= PS.p) t = a.t + PS.hold; }
        x.tPrev = x.t; x.t = t; x.lap = j; prev = i; }
    }
    /* pénalités en attente (messages officiels) : secondes ajoutées au temps final ; passage par les stands = perte au stand mesurée */
    S.forEach((x, i) => { const n = cars[i].n; x.t += (PEN.time[n] || 0) + (PEN.drive[n] || 0) * loss; });
    const fin = S.map((x, i) => i).sort((a, b) => (S[b].lap - S[a].lap) || (S[a].t - S[b].t));
    fin.forEach((i, k) => pos[i][k + 1]++); win[fin[0]]++;
  }
  const NS = P.NSIM;
  const rows = cars.map((c, i) => { const p = Array.from(pos[i], v => v / NS); let acc = 0, m = null, lo = null, hi = null;
    for (let k = 1; k <= nC; k++) { acc += p[k]; if (lo == null && acc >= 0.1) lo = k; if (m == null && acc >= 0.5) m = k; if (hi == null && acc >= 0.9) hi = k; }
    const exp = p.reduce((s2, v, k) => s2 + v * k, 0);
    return { n: c.n, d: c.d, now: order0.indexOf(i) + 1, p, win: p[1], podium: p[1] + p[2] + p[3], median: m, lo, hi, exp }; });
  rows.sort((a, b) => a.exp - b.exp);
  rows.forEach(r => { r.assumed = assumed.has(r.n); r.approx = M.approx[r.n] || (M.base[r.n] == null ? 'aucun tour propre récent' : null); });
  return { lap: leadDone, N, rows, model: M, pass: PS, loss, stints: ST, nsim: NS, assumed: [...assumed], pen: PEN };
}

export default { predict, PP };
