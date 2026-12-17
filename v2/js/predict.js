/* Pronos : simulation de la fin de course (Monte-Carlo) à partir de l'état à l'instant T.
   Règle absolue : rien de postérieur à T n'est utilisé (tours finis avant T, arrêts déjà faits, relais déjà commencés).

   1) Modèle de temps au tour, ajusté sur les tours propres déjà courus (ni arrêt, ni tour de sortie, ni neutralisation) :
        temps = base du pilote + décalage du pneu + usure du pneu × âge − carburant × tour
      Régression pondérée (tours récents plus lourds) avec des valeurs a priori pour les paramètres pneus/carburant
      tant que la course n'en a pas assez montré.
   2) Stratégie : chaque pilote s'arrête quand son pneu atteint la durée de relais observée dans CETTE course
      (sinon valeur a priori), avec un aléa ; obligation d'utiliser 2 types de pneus secs.
   3) Course tour par tour pour chaque simulation : bruit de tour, aléa de forme du pilote, air sale,
      dépassement selon l'avantage de rythme (sinon bloqué derrière), voiture de sécurité aléatoire.
   4) Sortie : probabilités de chaque place, et événements des prochains tours (dépassements, arrêts). */
import F1 from './engine.js';

export const PP = {
  NSIM: 400,
  FUEL: 0.05,                          /* gain de temps par tour dû au carburant brûlé (a priori) */
  DEG: { S: 0.08, M: 0.05, H: 0.03 },  /* usure : s perdues par tour d'âge (a priori) */
  OFF: { S: -0.6, M: 0, H: 0.5 },      /* écart entre pneus neufs, par rapport au medium (a priori) */
  LIFE: { S: 22, M: 32, H: 42 },       /* durée de relais (a priori) */
  PRIOR_W: 30,                         /* poids des valeurs a priori (en « tours » équivalents) */
  HALF: 6,                            /* demi-vie de la pondération des tours (tours) */
  SIG_BASE: 0.12,                      /* aléa de forme d'un pilote sur la fin de course (s/tour) */
  PASS_MID: 1.0, PASS_W: 0.35,         /* dépassement : 50 % par tour avec 1,0 s/tour d'avance, pente 0,35 */
  HOLD: 0.5, DIRTY: 0.15, CLOSE: 1.0,  /* bloqué : 0,5 s derrière ; air sale : +0,15 s/tour à moins de 1 s */
  SC_P: 0.012, SC_LAPS: [3, 5], SC_LAP: 30, SC_GAP: 0.8, SC_LOSS: 0.5, /* voiture de sécurité : 1,2 %/tour */
  DNF_P: 0.0004,
  WORTH: 10, HAZ: 0.2,                  /* arrêt non obligatoire si rentable de plus de WORTH s ; HAZ = chance par tour une fois la cible atteinte */
  H: 3                                 /* horizon des événements à court terme (tours) */
};

const med = v => { const w = v.filter(Number.isFinite).sort((a, b) => a - b); return w.length ? w[w.length >> 1] : null; };
const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = r => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const DRY = ['S', 'M', 'H'];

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

/* modèle de temps au tour ajusté sur les tours propres finis avant T */
function fitPace(R, T, cars, P) {
  const nowLap = Math.max(...cars.map(c => c.done)), obs = [];
  for (const c of cars) { const L = R.L[c.n] || [];
    for (let l = 2; l <= c.done; l++) { const a = L[l]; if (!a || !Number.isFinite(a.dur) || a.end > T || a.out || R.isPitLap(c.n, l) || R.lapNeutral(c.n, l)) continue;
      const st = (R.ST[c.n] || []).filter(s => s.from <= l).pop(); if (!st || !DRY.includes(st.c)) continue;
      obs.push({ n: c.n, l, y: a.dur, c: st.c, age: st.age0 + (l - st.from), w: Math.pow(0.5, (nowLap - l) / P.HALF) }); } }
  /* rejet des tours anormaux (trafic, erreur) : > 2 s au-dessus de la médiane du pilote */
  const byN = {}; obs.forEach(o => (byN[o.n] ??= []).push(o.y)); const mN = {}; for (const n in byN) mN[n] = med(byN[n]);
  let use = obs.filter(o => o.y < mN[o.n] + 2);
  const drivers = [...new Set(use.map(o => o.n))], di = {}; drivers.forEach((n, i) => di[n] = i);
  const K = drivers.length, iOS = K, iOH = K + 1, iD = { S: K + 2, M: K + 3, H: K + 4 }, iF = K + 5, NP = K + 6;
  let theta = null, sig = 0.4;
  for (let pass = 0; pass < 2 && K; pass++) {
    const A = Array.from({ length: NP }, () => Array(NP).fill(0)), b = Array(NP).fill(0);
    for (const o of use) { const x = new Map([[di[o.n], 1], [iD[o.c], o.age], [iF, -o.l]]); if (o.c === 'S') x.set(iOS, 1); if (o.c === 'H') x.set(iOH, 1);
      for (const [i, xi] of x) { b[i] += o.w * xi * o.y; for (const [j, xj] of x) A[i][j] += o.w * xi * xj; } }
    const prior = (i, mu, w) => { A[i][i] += w; b[i] += w * mu; };
    prior(iOS, P.OFF.S, P.PRIOR_W); prior(iOH, P.OFF.H, P.PRIOR_W);
    DRY.forEach(c => prior(iD[c], P.DEG[c], P.PRIOR_W * 50)); /* l'âge varie de ~20 : même poids relatif qu'un décalage */
    prior(iF, P.FUEL, P.PRIOR_W * 300);
    for (let i = 0; i < K; i++) A[i][i] += 1e-6;
    theta = solve(A, b);
    const resid = use.map(o => o.y - (theta[di[o.n]] + (o.c === 'S' ? theta[iOS] : o.c === 'H' ? theta[iOH] : 0) + theta[iD[o.c]] * o.age - theta[iF] * o.l));
    const mad = med(resid.map(Math.abs)) || 0.3; sig = Math.min(0.8, Math.max(0.2, 1.48 * mad));
    use = use.filter((o, k) => Math.abs(resid[k]) < 3 * sig);
  }
  const base = {}, nb = {}; use.forEach(o => nb[o.n] = (nb[o.n] || 0) + 1);
  const bases = drivers.map(n => theta[di[n]]), fallback = (med(bases) ?? 90) + 0.5;
  for (const c of cars) base[c.n] = di[c.n] != null ? theta[di[c.n]] : fallback;
  const off = { S: theta ? theta[iOS] : P.OFF.S, M: 0, H: theta ? theta[iOH] : P.OFF.H };
  const deg = { S: theta ? theta[iD.S] : P.DEG.S, M: theta ? theta[iD.M] : P.DEG.M, H: theta ? theta[iD.H] : P.DEG.H };
  const fuel = theta ? theta[iF] : P.FUEL;
  return { base, nb, off, deg, fuel, sig, nObs: use.length };
}

/* durée de relais observée dans cette course (relais terminés par un arrêt avant T) */
function stintLife(R, T, P) {
  const L = { S: [], M: [], H: [] };
  for (const d of R.D) { const sts = R.ST[d.n] || [], pits = (R.PIT[d.n] || []).filter(p => p.out <= T);
    sts.forEach((s, i) => { const nx = sts[i + 1]; if (!nx || !DRY.includes(s.c)) return; if (!pits.some(p => p.lap === nx.from - 1)) return;
      L[s.c].push(s.age0 + (nx.from - s.from)); }); }
  const out = {}; DRY.forEach(c => { const v = L[c].sort((a, b) => a - b); out[c] = v.length >= 2 ? v[Math.floor(v.length * 0.75)] : P.LIFE[c]; out[c + 'n'] = v.length; });
  return out;
}

export function predict(R, T, opt = {}) {
  const P = { ...PP, ...opt }, N = R.N, cars = snapshot(R, T);
  if (cars.length < 2) return null;
  const leadDone = Math.max(...cars.map(c => c.done)); if (leadDone >= N) return { over: true, lap: leadDone };
  const M = fitPace(R, T, cars, P), life = stintLife(R, T, P);
  R.pitLoss ??= F1.measurePitLoss(R);
  const loss = Number.isFinite(R.pitLoss?.green) ? R.pitLoss.green : 22, lossSC = Number.isFinite(R.pitLoss?.neutral) ? R.pitLoss.neutral : loss * P.SC_LOSS;
  const neuNow = R.neutralAt ? R.neutralAt(T) : null;
  const nC = cars.length, idx = {}; cars.forEach((c, i) => idx[c.n] = i);
  const pos = cars.map(() => new Float64Array(nC + 1)), stopH = new Float64Array(nC), win = new Float64Array(nC);
  /* ordre actuel (au dernier passage de ligne, à nombre de tours égal) */
  const order0 = cars.map((c, i) => i).sort((a, b) => (cars[b].done - cars[a].done) || (cars[a].t - cars[b].t));
  const pairs = []; for (let k = 1; k < order0.length; k++) { const A = cars[order0[k - 1]], B = cars[order0[k]];
    if (A.done === B.done || B.done === A.done - 1) pairs.push({ a: order0[k - 1], b: order0[k], swap: 0 }); }
  const r = rng((opt.seed ?? 1) * 7919 + leadDone * 104729);
  const lapPace = (i, j, c, age) => M.base[cars[i].n] + (M.off[c] ?? 0) + (M.deg[c] ?? 0.05) * age - M.fuel * j;
  const nextComp = (used, cur, remaining) => { /* le plus tendre qui tient la distance ; changer de type si obligatoire */
    const must = used.size < 2; const cand = DRY.filter(c => !must || c !== cur);
    return cand.find(c => life[c] >= remaining) || cand[cand.length - 1]; };

  for (let s = 0; s < P.NSIM; s++) {
    /* état de chaque voiture pour cette simulation */
    const S = cars.map(c => { const age = c.age0 + (c.done + 1 - c.from) - 1; /* âge au dernier tour bouclé */
      return { lap: c.done, t: c.t, c: c.c, age: c.pitNow ? -1 : age, used: new Set(c.used), form: gauss(r) * P.SIG_BASE,
        pitNow: c.pitNow, fixNext: c.fixNext, target: 30, stopped: 0, out: false }; });
    /* arrêts : chaque relais reçoit une cible d'âge (durée de relais de la course ± 15 %). Avant la cible : pas d'arrêt
       (sauf voiture de sécurité opportune). Après : 30 % de chances par tour, si l'arrêt est obligatoire (2 types de pneus)
       ou s'il est rentable (temps regagné sur la fin de course > perte au stand + 3 s). */
    const plan = (x, j) => { x.target = (life[x.c] || 30) * (1 + 0.15 * gauss(r));
      /* dernier arrêt obligatoire : pas avant que le pneu suivant puisse tenir jusqu'à l'arrivée */
      if (x.used.size < 2) { const nc = nextComp(x.used, x.c, N - j); x.target = Math.max(x.target, N - (life[nc] || 30) * (1 + 0.1 * gauss(r)) - (j - x.age)); } };
    const worth = (x, j) => { const rem = N - j, nc = nextComp(x.used, x.c, rem); let g = 0;
      for (let k = 1; k <= rem; k++) g += ((M.off[x.c] ?? 0) + (M.deg[x.c] ?? .05) * (x.age + k)) - ((M.off[nc] ?? 0) + (M.deg[nc] ?? .05) * (k - 1));
      return g > loss + P.WORTH; };
    const wantStop = (x, j) => { const rem = N - j, must = x.used.size < 2;
      if (must && rem <= 1) return true;
      if (rem <= 1) return false;
      if (x.age + 1 < x.target) return false;
      return (must || worth(x, j)) && r() < P.HAZ; };
    S.forEach(x => plan(x, x.lap));
    let sc = 0, scType = null;
    if (neuNow) { sc = neuNow.type === 'VSC' ? 1 : 2; scType = neuNow.type === 'VSC' ? 'VSC' : 'SC'; }
    for (let j = Math.min(...S.map(x => x.lap)) + 1; j <= N; j++) {
      /* chaque voiture boucle son tour j (une voiture en retard d'un tour le boucle plus tard : même indice, autre instant) */
      const act = []; S.forEach((x, i) => { if (!x.out && x.lap === j - 1) act.push(i); }); if (!act.length) continue;
      if (!sc && j > leadDone + 1 && r() < P.SC_P) { sc = P.SC_LAPS[0] + Math.floor(r() * (P.SC_LAPS[1] - P.SC_LAPS[0] + 1)); scType = r() < 0.5 ? 'SC' : 'VSC'; }
      act.sort((a, b) => S[a].t - S[b].t);
      const tt = {};
      for (const i of act) { const x = S[i];
        if (r() < P.DNF_P) { x.out = true; continue; }
        let pit = false;
        x.wasNow = false; if (x.pitNow) { pit = true; x.pitNow = false; x.wasNow = true; }
        else if (wantStop(x, j) || (sc && N - j > 3 && x.age + 6 >= x.target && (x.used.size < 2 || worth(x, j)))) {
          pit = true; const nc = nextComp(x.used, x.c, N - j); x.c = nc; x.used.add(nc); x.age = -1; }
        x.age += 1;
        let lt = lapPace(i, j, x.c, x.age) + x.form + gauss(r) * M.sig;
        let fixed = false; if (x.fixNext) { lt = Math.max(x.fixNext - x.t, T - x.t) + gauss(r) * 0.15; x.fixNext = null; fixed = true; }
        if (pit) { lt += sc ? lossSC : loss; x.stopped++; if (j - leadDone <= P.H && !x.wasNow) x.stopH = true; plan(x, j); }
        if (sc && !fixed) lt += scType === 'SC' ? P.SC_LAP : P.SC_LAP * 0.6;
        tt[i] = lt; x.pitLap = pit; }
      /* interactions : dans l'ordre du passage précédent */
      let prev = null;
      for (const i of act) { const x = S[i]; if (x.out) continue; let t = x.t + tt[i];
        if (prev != null) { const a = S[prev]; const tA = a.t; /* déjà mis à jour */
          const close = x.t - a.tPrev < 2.5 && !x.pitLap && !a.pitLap;
          if (sc && scType === 'SC') t = Math.max(t, tA + P.SC_GAP);
          else if (close) { if (x.t - a.tPrev < P.CLOSE) t += P.DIRTY;
            if (t < tA + 0.2) { const adv = (a.lt ?? tt[prev]) - tt[i]; const p = 1 / (1 + Math.exp(-(adv - P.PASS_MID) / P.PASS_W));
              if (r() >= p) t = tA + P.HOLD * (0.6 + 0.8 * r()); } } }
        x.tPrev = x.t; x.t = t; x.lt = tt[i]; x.lap = j; prev = i; }
      if (sc && j > leadDone) sc--;
      /* positions à l'horizon court */
      if (j === leadDone + P.H) { const ord = S.map((x, i) => i).filter(i => !S[i].out).sort((a, b) => (S[b].lap - S[a].lap) || (S[a].t - S[b].t)), rk = {};
        ord.forEach((i, k) => rk[i] = k); pairs.forEach(pq => { if (rk[pq.b] != null && rk[pq.a] != null && rk[pq.b] < rk[pq.a]) pq.swap++; }); }
    }
    S.forEach((x, i) => { if (x.stopH) stopH[i]++; });
    const fin = S.map((x, i) => i).sort((a, b) => (S[a].out - S[b].out) || (S[b].lap - S[a].lap) || (S[a].t - S[b].t));
    fin.forEach((i, k) => { if (!S[i].out) pos[i][k + 1]++; else pos[i][0]++; }); win[fin[0]]++;
  }
  const NS = P.NSIM;
  const rows = cars.map((c, i) => { const p = Array.from(pos[i], v => v / NS); let acc = 0, m = null; for (let k = 1; k <= nC; k++) { acc += p[k]; if (m == null && acc >= 0.5) m = k; }
    let lo = null, hi = null; acc = 0; for (let k = 1; k <= nC; k++) { acc += p[k]; if (lo == null && acc >= 0.1) lo = k; if (hi == null && acc >= 0.9) hi = k; }
    const exp = p.reduce((s, v, k) => s + (k ? v * k : 0), 0) / Math.max(1e-9, 1 - p[0]);
    return { n: c.n, d: c.d, now: order0.indexOf(i) + 1, p, win: p[1], podium: p[1] + p[2] + p[3], median: m, lo, hi, exp, dnf: p[0],
      stopSoon: stopH[i] / NS, pace: M.base[c.n], c: c.c, age: c.age0 + (c.done - c.from), mustStop: c.mustStop }; });
  rows.sort((a, b) => a.exp - b.exp);
  const ev = pairs.map(pq => ({ a: cars[pq.a].n, b: cars[pq.b].n, p: pq.swap / NS, gap: cars[pq.b].t - cars[pq.a].t }));
  return { lap: leadDone, N, rows, pairs: ev, model: { ...M, life, loss }, nsim: NS };
}

export default { predict, PP };
