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
import { NEUTRAL as NS0 } from './stats.js';
import { STINTS, CIRCUITS, CIRCUIT_OF, LANES } from './relais.js';
import { FRESH } from './bonus.js';

export const PP = { NSIM: 400, NEAR: 1.0, MIN_NEAR: 10, MIN_OBS: 30, NEUTRAL: true };

const med = v => { const w = v.filter(Number.isFinite).sort((a, b) => a - b); return w.length ? w[w.length >> 1] : null; };
const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = r => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const DRY = ['S', 'M', 'H'], NAME = { S: 'tendres', M: 'mediums', H: 'durs' };

/* résolution d'un petit système linéaire (Gauss avec pivot) */
const OPT_CACHE = {};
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
/* Perte de rythme au secteur près (3 par tour) : chaque secteur est comparé à ce que le pilote faisait sur ses 5 tours propres
   précédents du même relais (+ l'usure mesurée du pneu). Un secteur raté = erreur ; 2 ou 3 secteurs de suite tous au-dessus de
   la dispersion normale (σ du secteur, mesurée sur le peloton) et au total > 0,3 s et > 2,5 erreurs-types = perte de rythme.
   Deux formes : 2-3 secteurs consécutifs, ou le même secteur 2-3 tours de suite (pneu qui lâche dans une zone).
   À moins d'1 s d'une autre voiture (il attaque ou défend), le secteur est corrigé du coût moyen d'une bagarre mesuré dans la course,
   avec la dispersion propre aux bagarres. */
function sectorDrop(R, T, cars, slope) {
  const cross = (n, l, k) => { const a = R.L[n]?.[l]; if (!a || a.st == null) return null; let t = a.st; for (let i = 0; i <= k; i++) { if (!Number.isFinite(a.s?.[i])) return null; t += a.s[i]; } return t <= T ? t : null; };
  const lineT = (n, l, k) => k < 0 ? cross(n, l - 1, 2) : cross(n, l, k);
  /* bagarre = une voiture du même tour à moins d'1 s ; trafic = une voiture d'un autre tour à moins d'1,5 s (on double ou on se fait
     prendre un tour, drapeaux bleus) : le secteur est alors écarté, ce n'est pas le rythme du pilote */
  const fight = (n, l, k) => { let f = false; for (const kk of [k - 1, k]) { const t = lineT(n, l, kk); if (t == null) continue; const L = kk < 0 ? l - 1 : l, K = kk < 0 ? 2 : kk;
      for (const d of R.D) { if (d.n === n) continue; const u = cross(d.n, L, K); if (u != null && Math.abs(u - t) < 1.0) f = true;
        for (const dl of [-1, 1]) { const w = cross(d.n, L + dl, K); if (w != null && Math.abs(w - t) < 1.5) return 'trafic'; } } } return f; };
  const clean = (n, l) => { const a = R.L[n]?.[l]; return a && l > 1 && !a.out && !R.isPitLap(n, l) && !R.lapNeutral(n, l); };
  /* secteurs récents de chaque pilote dans son relais actuel, avec leur référence */
  const seq = {}, res = [[], [], []];
  for (const c of cars) { const st = (R.ST[c.n] || []).filter(x => x.from <= c.done + 1).pop(); if (!st || slope[st.c] == null) continue; const out = [];
    for (let l = Math.max(st.from + 1, c.done - 12); l <= c.done + 1; l++) { if (!clean(c.n, l)) continue;
      const prev = []; for (let q = l - 1; q > st.from && prev.length < 5; q--) if (clean(c.n, q) && R.L[c.n][q].end <= T) prev.push(q);
      if (prev.length < 3) continue;
      const ref = [0, 1, 2].map(k => med(prev.map(q => R.L[c.n][q].s?.[k]))), tot = ref.reduce((a, b) => a + (b || 0), 0), ageRef = med(prev.map(q => st.age0 + q - st.from));
      for (let k = 0; k < 3; k++) { const v = R.L[c.n][l].s?.[k]; if (!Number.isFinite(v) || !Number.isFinite(ref[k]) || cross(c.n, l, k) == null) continue;
        const e = v - ref[k] - slope[st.c] * (ref[k] / tot) * (st.age0 + l - st.from - ageRef), f = fight(c.n, l, k);
        if (f === 'trafic') continue; out.push({ l, k, e, f }); if (!f) res[k].push(e); } }
    seq[c.n] = { out, c: st.c }; }
  const disp = v => 1.48 * med(v.map(x => Math.abs(x - med(v))));
  const sg = res.map(v => v.length >= 20 ? disp(v) : null);
  /* en bagarre (moins d'1 s) : coût et dispersion mesurés sur les secteurs en bagarre de la course ; trop peu de cas = secteur exclu */
  const fr = [[], [], []]; for (const n in seq) seq[n].out.forEach(x => { if (x.f) fr[x.k].push(x.e); });
  const fCost = fr.map((v, k) => v.length >= 15 && sg[k] != null ? med(v) - med(res[k]) : null), fSg = fr.map(v => v.length >= 15 ? disp(v) : null);
  const adj = x => x.f ? (fCost[x.k] == null ? null : { e: x.e - fCost[x.k], s: fSg[x.k] }) : (sg[x.k] == null ? null : { e: x.e, s: sg[x.k] });
  const test = w => { const v = w.map(adj); if (v.some(z => !z)) return null; const sum = v.reduce((a, z) => a + z.e, 0), se = Math.sqrt(v.reduce((a, z) => a + z.s ** 2, 0));
    return v.every(z => z.e > z.s) && sum > 0.3 && sum > 2.5 * se ? sum : null; };
  const drop = {};
  for (const n in seq) { const all = seq[n].out, c = seq[n].c; let hit = null;
   /* une perte constatée reste signalée 2 tours (6 secteurs) : on teste aussi les fenêtres finissant un peu plus tôt */
   for (let end = all.length; end >= Math.max(2, all.length - 5) && !hit; end--) { const out = all.slice(0, end), last = out[out.length - 1];
    /* A : 2 ou 3 secteurs consécutifs (le dernier couru inclus) */
    for (const m of [3, 2]) { const w = out.slice(-m); if (w.length < m || (w[m - 1].l * 3 + w[m - 1].k) - (w[0].l * 3 + w[0].k) !== m - 1) continue;
      const sum = test(w); if (sum != null) { hit = { sum, m, w, kind: 'suite' }; break; } }
    /* B : le même secteur sur 2 ou 3 tours de suite (dernier passage inclus) : typique d'un pneu qui lâche dans une zone précise */
    if (!hit) for (const m of [3, 2]) { const w = out.filter(x => x.k === last.k).slice(-m); if (w.length < m || w[m - 1] !== last || w[m - 1].l - w[0].l !== m - 1) continue;
      const sum = test(w); if (sum != null) { hit = { sum, m, w, kind: 'même' }; break; } }
   }
    if (hit) { const { sum, m, w } = hit; drop[n] = { loss: sum, perLap: hit.kind === 'suite' ? sum * 3 / m : sum / m, c, m, kind: hit.kind, fromLap: w[0].l,
      from: `T${w[0].l} S${w[0].k + 1}`, to: `T${w[m - 1].l} S${w[m - 1].k + 1}`, fights: w.filter(x => x.f).length }; } }
  return drop;
}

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
  const drop = sig ? sectorDrop(R, T, cars, slope) : {};
  const base = {};
  const approx = {}, baseK = {};
  for (const c of cars) { const sts = (R.ST[c.n] || []).filter(x => x.from <= c.done).reverse();
    /* relais actuel d'abord ; s'il a moins de 2 tours propres (arrêt récent), le relais précédent */
    for (const st of sts) { const to = sts[sts.indexOf(st) - 1]?.from - 1 || c.done, v = [];
      if (slope[st.c] == null || off[st.c] == null) continue;
      for (let l = Math.min(to, c.done, drop[c.n] ? drop[c.n].fromLap - 1 : 1e9); l >= st.from && v.length < 3; l--) if (okLap(c.n, l)) v.push(R.L[c.n][l].dur - slope[st.c] * (st.age0 + l - st.from) - off[st.c]);
      if (v.length >= 2) { base[c.n] = med(v); baseK[c.n] = v.length; if (st !== sts[0]) approx[c.n] = 'niveau pris sur son relais précédent'; break; } }
    /* pneu non mesuré : son rythme récent, gardé constant jusqu'à son arrêt (signalé) */
    if (base[c.n] == null) { const v = []; for (let l = c.done; l > 1 && v.length < 3; l--) if (okLap(c.n, l)) v.push(R.L[c.n][l].dur);
      if (v.length >= 2) { base[c.n] = med(v); baseK[c.n] = v.length; approx[c.n] = 'pneu pas encore mesuré : rythme récent gardé constant'; } } }
  const seen = DRY.filter(c => slope[c] != null && off[c] != null);
  return { base, baseK, approx, drop, off, offSE, slope, slopeSE, sig, seen, nSl, pairs: Object.fromEntries(Object.entries(pair).map(([k, v]) => [k, v.length])) };
}

/* relais : durées des relais terminés par un arrêt avant T ; plus long relais vu (terminé ou en cours) */
function stints(R, T, cars) {
  const done = { S: [], M: [], H: [] }, longest = { S: 0, M: 0, H: 0 };
  for (const d of R.D) { const sts = R.ST[d.n] || [], pits = (R.PIT[d.n] || []).filter(p => p.out <= T);
    sts.forEach((s, i) => { const nx = sts[i + 1]; if (!nx || !DRY.includes(s.c) || !pits.some(p => p.lap === nx.from - 1 || p.lap === nx.from)) return;
      const len = s.age0 + (nx.from - s.from); done[s.c].push(len); longest[s.c] = Math.max(longest[s.c], len); }); }
  cars.forEach(c => { if (DRY.includes(c.c)) longest[c.c] = Math.max(longest[c.c], c.age0 + (c.done - c.from + 1)); });
  return { done, longest };
}

/* dépassements en piste entre voisins, tour par tour (sans arrêt ni neutralisation dans les deux tours concernés) */
function passing(R, T, P) {
  let near = 0, pass = 0; const hold = [], OV = R.overtakes?.length ? R.overtakes.filter(o => o.at <= T) : null;
  const ends = l => R.D.map(d => ({ n: d.n, e: R.L[d.n]?.[l]?.end })).filter(x => x.e != null && x.e <= T).sort((a, b) => a.e - b.e);
  const ok = (n, l) => !R.isPitLap(n, l) && !R.isPitLap(n, l - 1) && !R.lapNeutral(n, l) && !R.L[n]?.[l]?.out;
  for (let l = 3; ; l++) { const prev = ends(l - 1), cur = ends(l); if (!cur.length) break; const rk = {}; cur.forEach((x, i) => rk[x.n] = i);
    for (let i = 1; i < prev.length; i++) { const A = prev[i - 1], B = prev[i]; if (B.e - A.e > P.NEAR || rk[A.n] == null || rk[B.n] == null || !ok(A.n, l) || !ok(B.n, l)) continue;
      near++;
      /* dépassement : d'après la liste officielle d'OpenF1 quand elle existe (B passe A pendant ce tour), sinon l'ordre aux lignes */
      const ov = OV ? OV.some(o => o.by === B.n && o.on === A.n && o.at > A.e && o.at <= R.L[B.n][l].end) : rk[B.n] < rk[A.n];
      if (ov) pass++; else { const g = R.L[B.n][l].end - R.L[A.n][l].end; if (g > 0 && g < 2) hold.push(g); } } }
  return { near, pass, p: near ? pass / near : null, hold: med(hold), src: OV ? 'officiel' : 'lignes' };
}

export function predict(R, T, opt = {}) {
  const P = { ...PP, ...opt }, N = R.N, cars = snapshot(R, T);
  if (cars.length < 2) return null;
  const leadDone = Math.max(...cars.map(c => c.done)); if (leadDone >= N) return { over: true, lap: leadDone };
  cars.forEach(c => c.age = c.age0 + (c.done - c.from)); /* âge au dernier tour bouclé */
  const M = fitPace(R, T, cars, P), ST = stints(R, T, cars), PS = passing(R, T, P);
  const nStops = Object.values(R.PIT).flat().filter(p => p.out <= T).length;
  /* perte au stand mesurée sur les arrêts déjà faits (recalculée à chaque nouvel arrêt) */
  if (R._plN !== nStops) { R.pitLoss = F1.measurePitLoss(R, T); R._plN = nStops; }
  let loss = nStops >= 3 && Number.isFinite(R.pitLoss?.green) ? R.pitLoss.green : null, lossSrc = loss == null ? null : 'mesurée';
  /* moins de 3 arrêts : temps dans la voie des stands de ce circuit les années passées × rapport perte / voie mesuré sur les courses précédentes */
  if (loss == null && P.LOSSHIST !== false) { const ci = CIRCUITS.indexOf(CIRCUIT_OF[R.sk] ?? ''), prior = LANES.filter(l => l[0] < R.sk);
    const ln = med(prior.filter(l => l[1] === ci).map(l => l[2])), k = med(prior.filter(l => l[3] != null).map(l => l[3] / l[2]));
    if (ln != null && k != null) { loss = ln * k; lossSrc = 'voie des stands des années passées'; } else if (NS0.lossGreen) { loss = NS0.lossGreen; lossSrc = 'moyenne des courses passées'; } }
  /* ce qui manque pour simuler honnêtement */
  const missing = [];
  if (!M.sig) missing.push('pas assez de tours propres pour mesurer les rythmes');
  if (M.sig && !M.seen.length) missing.push('aucun pneu mesuré (il faut 2 relais de 5 tours et un arrêt)');
  else if (M.sig && cars.filter(c => M.base[c.n] == null).length > cars.length / 4) missing.push('trop de pilotes sans 2 tours propres récents');
  if (PS.near < P.MIN_NEAR) missing.push(`dépassements : ${PS.near} tour${PS.near > 1 ? 's' : ''} à moins d'1 s observé${PS.near > 1 ? 's' : ''} (il en faut ${P.MIN_NEAR})`);
  if (loss == null) missing.push('perte au stand : moins de 3 arrêts observés');
  /* pluie (météo OpenF1, dernières 10 minutes) : les rythmes mesurés sur le sec ne valent plus */
  const wx = (R.weather || []).filter(w => w.at <= T && w.at > T - 600);
  if (wx.some(w => w.rain > 0)) missing.push('pluie sur le circuit : les rythmes mesurés sur piste sèche ne valent plus');
  const known = c => M.seen.includes(c) && ST.done[c].length > 0; /* pneu mesuré : rythme + au moins un relais terminé */
  const allDone = DRY.flatMap(c => ST.done[c]);
  if (P.STOPS === 'old' && !allDone.length) missing.push('aucun relais terminé : on ne sait pas encore quand ils s\'arrêtent');
  if (cars.some(c => c.mustStop) && M.seen.length < 2) missing.push('un seul type de pneu couru : rythme du pneu suivant inconnu');
  /* pilote sur un pneu dont aucun relais n'est encore terminé : durée prise parmi les relais terminés tous pneus confondus (signalé) */
  const assumed = new Set(cars.filter(c => DRY.includes(c.c) && !ST.done[c.c]?.length).map(c => c.n));
  /* pas de % tant que les 5 premiers n'ont pas tous leur niveau mesuré sur leur relais actuel (sinon le 1er tour après les arrêts donne n'importe quoi) */
  if (M.sig && P.TOP5 === true) { const top = cars.slice().sort((a, b) => (b.done - a.done) || (a.t - b.t)).slice(0, 5).filter(c => M.base[c.n] == null || /^niveau pris/.test(M.approx[c.n] || '')); /* pneu non mesuré mais rythme récent connu : accepté (signalé ≈) */
    if (top.length) missing.push(`niveau pas encore mesuré sur leur relais actuel : ${top.map(c => c.d.code).join(', ')} (5 premiers)`); }
  if (missing.length) return { lap: leadDone, N, missing: [...new Set(missing)], model: M, pass: PS, loss, lossSrc };

  const PEN = penalties(R, T), nxt = [];
  const nC = cars.length, pos = cars.map(() => new Float64Array(nC + 1)), win = new Float64Array(nC);
  const order0 = cars.map((c, i) => i).sort((a, b) => (cars[b].done - cars[a].done) || (cars[a].t - cars[b].t));
  const r = rng((opt.seed ?? 1) * 7919 + leadDone * 104729);
  /* persistance des écarts de rythme : part des écarts mesurés entre pilotes qu'on garde jusqu'à l'arrivée (1 = tout, mesurée sur les courses passées) */
  const bMed = med(Object.values(M.base)), K = P.PACEK ?? 1;
  /* gain des pneus neufs que le modèle linéaire ne voit pas : médiane des courses antérieures (pondérée par le nombre de tours), appliquée aux relais qui commencent dans la simulation */
  const fresh = P.FRESH ?? (() => { const v = FRESH.filter(f => f[0] < R.sk); if (!v.length) return 0; const w = v.flatMap(f => Array(Math.ceil(f[2] / 20)).fill(f[1])).sort((a, b) => a - b); return w[w.length >> 1]; })();
  const lapPace = (i, j, c, age, db, dsl, dof) => { const b0 = M.base[cars[i].n], b = b0 == null ? null : bMed + K * (b0 - bMed); if (b == null) return null; return M.seen.includes(c) ? b + db[i] + M.off[c] + dof[c] + (M.slope[c] + dsl[c]) * age : b + db[i]; };
  /* pneu suivant : parmi les pneus dont le rythme est mesuré, le plus tendre dont on a déjà vu un relais assez long pour finir ; type différent si obligatoire */
  const nextComp = (used, cur, rem) => { const cand = DRY.filter(c => M.seen.includes(c) && (used.size >= 2 || c !== cur)); if (!cand.length) return null;
    return cand.find(c => ST.longest[c] >= rem) || cand.reduce((a, b) => ST.longest[b] > ST.longest[a] ? b : a); };
  /* âge visé pour l'arrêt : tiré parmi les relais terminés sur ce pneu (au-delà de l'âge actuel si possible) */
  /* pneu sans relais terminé : aucune durée mesurée → arrêt tiré uniformément dans la fenêtre permise par le règlement
     (entre maintenant et l'avant-dernier tour) : pas de durée inventée, seulement l'ignorance déclarée */
  /* Modèle d'arrêts appris sur les relais réels (Kaplan-Meier pondéré) : pour chaque pneu, probabilité qu'un relais s'arrête à chaque âge,
     d'après (poids) les relais déjà finis dans cette course (3), ceux des voitures encore en piste (3, « au moins aussi long »),
     ceux du même circuit les années passées (1), ceux de la saison en cours ailleurs (0,5) et le reste (0,15) ; longueurs ramenées à la distance de course.
     Les relais courus jusqu'à l'arrivée comptent comme « au moins aussi long » (censure). Seules les courses ANTÉRIEURES servent. */
  const circ = CIRCUITS.indexOf(CIRCUIT_OF[R.sk] ?? ''), KM = {};
  const km = c => { if (KM[c]) return KM[c]; const ev = new Map(), add = (len, end, w) => { const L = Math.max(1, Math.round(len)); const e = ev.get(L) || [0, 0]; e[0] += w * end; e[1] += w; ev.set(L, e); };
    for (const [sk, ci, cc, len, end, Nr] of STINTS) { if (cc !== c || sk >= R.sk) continue; const w = ci === circ ? 1 : sk >= 11234 ? 0.5 : 0.15; add(len * N / Nr, end, w); }
    (ST.done[c] || []).forEach(L => add(L, 1, 3)); cars.forEach(x => { if (x.c === c) add(x.age, 0, 3); });
    const ages = [...ev.keys()].sort((a, b) => a - b); let atRisk = [...ev.values()].reduce((s, e) => s + e[1], 0), S = 1; const surv = [[0, 1]];
    for (const t of ages) { const [d, n] = ev.get(t); if (atRisk > 0 && d > 0) { S *= 1 - d / atRisk; surv.push([t, S]); } atRisk -= n; }
    return KM[c] = surv; };
  /* âge d'arrêt tiré sachant que le pneu a déjà tenu « age » tours ; Infinity = pas d'arrêt avant l'arrivée selon le modèle */
  const drawStop = (c, age, maxAge) => { const sv = km(c); let Sa = 1; for (const [t, v] of sv) if (t <= age) Sa = v; if (Sa <= 0) return age + 1;
    const u = r(), lim = maxAge != null ? (() => { let Sm = Sa; for (const [t, v] of sv) if (t <= maxAge) Sm = v; return Sm; })() : 0;
    const target = Sa - u * (Sa - lim); /* inverse : premier âge où la survie passe sous la cible */
    for (const [t, v] of sv) if (t > age && v <= target + 1e-12) return t; return maxAge != null ? maxAge : Infinity; };
  /* Arrêt facultatif (deux pneus déjà utilisés) : probabilité par tour apprise sur les relais passés dans la même situation,
     régression logistique sur l'âge du pneu et les tours restants (en fraction de la course), courses antérieures seulement. */
  const optHaz = (() => { if (OPT_CACHE.k === R.sk && OPT_CACHE.N === N) return OPT_CACHE.f;
    const X = [], Y = [], W = [];
    for (const [sk, ci, cc, len, end, Nr, from, done, to] of STINTS) { if (!done || sk >= R.sk || from == null || to == null) continue; const w = ci === circ ? 1 : sk >= 11234 ? 0.5 : 0.25, a0 = len - (to - from + 1);
      for (let l = from; l <= to; l++) { const a = (a0 + l - from + 1) / Nr, rm = (Nr - l) / Nr; if (Nr - l < 2) break; X.push([1, a, rm, a * rm, a * a]); Y.push(end && l === to ? 1 : 0); W.push(w); } }
    let b = [ -4, 0, 0, 0, 0 ];
    for (let it = 0; it < 12 && X.length; it++) { const H = b.map(() => b.map(() => 0)), g = b.map(() => 0);
      X.forEach((x, k) => { const z = x.reduce((s, v, q) => s + v * b[q], 0), p = 1 / (1 + Math.exp(-z)), w = W[k] * p * (1 - p);
        x.forEach((v, q) => { g[q] += W[k] * (Y[k] - p) * v; x.forEach((u, t) => H[q][t] += w * v * u); }); });
      H.forEach((h, q) => h[q] += 1e-3); const d = solve(H, g); if (!d) break; b = b.map((v, q) => v + d[q]); }
    const f = (age, rem) => { if (rem < 2) return 0; const a = age / N, rm = rem / N; return 1 / (1 + Math.exp(-(b[0] + b[1] * a + b[2] * rm + b[3] * a * rm + b[4] * a * a))); };
    Object.assign(OPT_CACHE, { k: R.sk, N, f }); return f; })();
  const targetOld = x => { if (!ST.done[x.c]?.length) { const j = x.lap + 1, hi = x.age + Math.max(1, N - j - 1); return x.used.size < 2 ? x.age + 1 + Math.floor(r() * (hi - x.age)) : Infinity; }
    const v = ST.done[x.c]; const later = v.filter(L => L > x.age); const pool = later.length ? later : v; return pool.length ? pool[Math.floor(r() * pool.length)] : Infinity; };
  /* arrêt obligatoire restant : l'âge est tiré parmi les arrêts possibles avant l'avant-dernier tour */
  const target = x => P.STOPS === 'old' ? targetOld(x) : drawStop(x.c, Math.max(0, x.age), x.used.size < 2 ? Math.max(x.age + 1, x.age + (N - x.lap) - 1) : null);
  /* arrêt non obligatoire : seulement s'il rapporte, avec les mesures de la course : temps regagné d'ici l'arrivée
     (usure et écart de pneu mesurés) plus grand que la perte au stand mesurée */
  const pays = (x, j) => { const rem = N - j + 1, nc = nextComp(x.used, x.c, rem); if (nc == null || !M.seen.includes(x.c)) return false; let g = 0;
    for (let k = 1; k <= rem; k++) g += (M.off[x.c] + M.slope[x.c] * (x.age + k)) - (M.off[nc] + M.slope[nc] * (k - 1));
    return g > loss; };
  /* sous neutralisation, l'arrêt coûte moins (perte mesurée) : arrêt obligatoire fait maintenant si le pneu suivant a déjà tenu
     jusqu'à l'arrivée dans une course ; arrêt non obligatoire s'il rapporte avec cette perte réduite */
  const lossN = Number.isFinite(R.pitLoss?.neutral) ? R.pitLoss.neutral : NS0.lossNeutral ?? loss * 0.6;
  const neuNow = R.neutralAt ? R.neutralAt(T) : null;
  const paysN = (x, j) => { const rem = N - j + 1, nc = nextComp(x.used, x.c, rem); if (nc == null || !M.seen.includes(x.c)) return false; let g = 0;
    for (let k = 1; k <= rem; k++) g += (M.off[x.c] + M.slope[x.c] * (x.age + k)) - (M.off[nc] + M.slope[nc] * (k - 1)); return g > lossN; };
  const neuStop = (x, j) => { const rem = N - j + 1; if (rem <= 2) return false;
    if (x.used.size < 2) { const nc = nextComp(x.used, x.c, rem); return nc != null && (ST.longest[nc] || 0) >= rem; }
    return paysN(x, j); };
  const wantStop = (x, j) => { const rem = N - j + 1; if (rem <= 1) return false; const must = x.used.size < 2;
    if (P.STOPS === 'km') return x.age + 1 >= x.tg && nextComp(x.used, x.c, rem) != null;
    if (!must && P.STOPS !== 'mix') return r() < optHaz(x.age + 1, rem) && nextComp(x.used, x.c, rem) != null && (P.STOPS === 'haz' || pays(x, j));
    if (must) return x.age + 1 >= x.tg && nextComp(x.used, x.c, rem) != null;
    return pays(x, j); };

  for (let s = 0; s < P.NSIM; s++) {
    const S = cars.map(c => ({ lap: c.done, t: c.t, c: c.c, age: c.pitNow ? -1 : c.age, used: new Set(c.used), pitNow: c.pitNow, fixNext: c.fixNext, tg: 0, out: false }));
    /* neutralisation : en cours à T (durée restante tirée parmi les durées passées plus longues que ce qui est déjà couru), sinon aléatoire */
    let neu = null;
    if (neuNow && neuNow.type !== 'RED') { const done0 = Math.max(0, leadDone - (neuNow.lap || leadDone)), pool = (neuNow.type === 'SC' ? NS0.scLaps : NS0.vscLaps).filter(d => d > done0);
      neu = { type: neuNow.type, left: pool.length ? pool[Math.floor(r() * pool.length)] - done0 : 1 }; }
    S.forEach(x => x.tg = target(x));
    /* incertitude des mesures (pas inventée : erreur-type de chaque mesure) : niveau sur k tours, pentes et écarts de pneus */
    const U = P.NOUNC ? 0 : 1, db = cars.map(c => M.baseK[c.n] ? U * gauss(r) * 1.25 * M.sig / Math.sqrt(M.baseK[c.n]) : 0);
    const dsl = {}, dof = {}; M.seen.forEach(c => { dsl[c] = U * gauss(r) * (M.slopeSE[c] || 0); dof[c] = U * gauss(r) * (M.offSE[c] || 0); });
    for (let j = Math.min(...S.map(x => x.lap)) + 1; j <= N; j++) {
      const act = []; S.forEach((x, i) => { if (x.lap === j - 1) act.push(i); }); if (!act.length) continue;
      act.sort((a, b) => S[a].t - S[b].t);
      if (j > leadDone && !neu && P.NEUTRAL) { const u = r(); if (u < NS0.scPerLap) neu = { type: 'SC', left: NS0.scLaps[Math.floor(r() * NS0.scLaps.length)] || 3 };
        else if (u < NS0.scPerLap + NS0.vscPerLap) neu = { type: 'VSC', left: NS0.vscLaps[Math.floor(r() * NS0.vscLaps.length)] || 2 }; }
      const tt = {};
      for (const i of act) { const x = S[i]; let pit = false;
        if (!x.out && P.NEUTRAL && j > leadDone && r() < NS0.dnfPerCarLap) x.out = true; /* abandon : fréquence mesurée sur les saisons passées */
        if (x.out) { tt[i] = 0; continue; }
        if (x.pitNow) { pit = true; x.pitNow = false; x.wasNow0 = true; }
        else if (!P.NOSTOP && !x.out && !x.fixNext && (neu ? neuStop(x, j) : wantStop(x, j))) { /* tour déjà presque fini (passage déduit de l'écart en direct) : pas d'arrêt possible */ pit = true; const nc = nextComp(x.used, x.c, N - j + 1); x.c = nc; x.used.add(nc); x.age = -1; }
        x.age += 1;
        let lt = (lapPace(i, j, x.c, x.age, db, dsl, dof) ?? 120) + gauss(r) * M.sig;
        if (!x.stopped && !pit && M.drop[cars[i].n]) lt += M.drop[cars[i].n].perLap; /* perte mesurée, gardée jusqu'à son arrêt */
        if (x.stopped || pit) lt += fresh; /* nouveau relais commencé dans la simulation */
        if (x.fixNext) { lt = Math.max(x.fixNext - x.t, T - x.t) + gauss(r) * 0.1; x.fixNext = null; }
        else { if (neu) lt *= neu.type === 'SC' ? NS0.scLapRatio : NS0.vscLapRatio; if (pit) lt += neu ? lossN : loss; }
        if (pit) { x.tg = target(x); x.stopped = true; if (x.first == null && !x.wasNow0) x.first = j; }
        tt[i] = lt; x.pitLap = pit; }
      /* dans l'ordre du passage précédent : à moins d'1 s derrière et plus rapide, il passe avec la fréquence mesurée, sinon reste derrière */
      let prev = null;
      for (const i of act) { const x = S[i]; if (x.out) continue; let t = x.t + tt[i];
        if (prev != null) { const a = S[prev];
          /* voiture de sécurité : le peloton se regroupe à l'écart mesuré au redémarrage (même tour seulement) */
          if (neu?.type === 'SC' && !x.pitLap && x.t - a.tPrev < 60) t = Math.max(a.t + NS0.restartGap, Math.min(t, a.t + NS0.restartGap));
          else if (!neu && x.t - a.tPrev <= P.NEAR && !x.pitLap && !a.pitLap && t < a.t && r() >= PS.p) t = a.t + PS.hold; }
        x.tPrev = x.t; x.t = t; x.lap = j; prev = i; }
      if (neu && j > leadDone && --neu.left <= 0) neu = null;
    }
    /* pénalités en attente (messages officiels) : secondes ajoutées au temps final ; passage par les stands = perte au stand mesurée */
    S.forEach((x, i) => { const n = cars[i].n; x.t += (PEN.time[n] || 0) + (PEN.drive[n] || 0) * loss; });
    S.forEach((x, i) => { (nxt[i] ??= []).push(x.first ?? 0); });
    const fin = S.map((x, i) => i).sort((a, b) => (S[a].out - S[b].out) || (S[b].lap - S[a].lap) || (S[a].t - S[b].t));
    fin.forEach((i, k) => { if (S[i].out) pos[i][0]++; else pos[i][k + 1]++; }); if (!S[fin[0]].out) win[fin[0]]++;
  }
  const NS = P.NSIM;
  const rows = cars.map((c, i) => { const p = Array.from(pos[i], v => v / NS); let acc = 0, m = null, lo = null, hi = null;
    for (let k = 1; k <= nC; k++) { acc += p[k]; if (lo == null && acc >= 0.1) lo = k; if (m == null && acc >= 0.5) m = k; if (hi == null && acc >= 0.9) hi = k; }
    const exp = p.reduce((s2, v, k) => s2 + v * k, 0);
    const ns = (nxt[i] || []).slice().sort((a, b) => a - b), stopP = ns.filter(v => v > 0).length / (ns.length || 1), stopMed = med(ns.filter(v => v > 0));
    return { n: c.n, d: c.d, now: order0.indexOf(i) + 1, p, stopP, stopMed, stopLo: ns.filter(v => v > 0)[Math.floor(ns.filter(v => v > 0).length * 0.1)] ?? null, stopHi: ns.filter(v => v > 0)[Math.floor(ns.filter(v => v > 0).length * 0.9)] ?? null, win: p[1], podium: p[1] + p[2] + p[3], median: m, lo, hi, exp }; });
  rows.sort((a, b) => a.exp - b.exp);
  rows.forEach(r => { r.assumed = assumed.has(r.n); r.approx = M.approx[r.n] || (M.base[r.n] == null ? 'aucun tour propre récent' : null); });
  return { lap: leadDone, N, rows, model: M, pass: PS, loss, lossSrc, stints: ST, nsim: NS, assumed: [...assumed], pen: PEN, wx: wx[wx.length - 1] || null };
}

export default { predict, PP };
