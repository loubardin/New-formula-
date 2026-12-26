/* Faits mesurés à l'instant T, sans rien inventer :
   1) rattrapages : écart entre deux voisins et vitesse à laquelle il change, mesurée sur leurs derniers tours propres communs ;
      tour où l'écart passerait sous 1 s si ces rythmes restent identiques (fourchette = incertitude de la mesure) ;
   2) arrêts : règle des 2 types de pneus secs, âge du pneu, plus long relais déjà terminé dans la course sur ce pneu ;
      place à la sortie s'il s'arrêtait maintenant, avec la perte au stand mesurée sur les arrêts de la course.
   Rien n'est affiché tant que la course ne l'a pas mesuré. Seuls des tours finis avant T sont utilisés. */
import F1 from './engine.js';

export const TP = { K: 5, MIN: 3, NEAR: 1.0, SIG: 2 }; /* K derniers tours ; au moins MIN ; « au contact » = moins d'1 s ; vitesse retenue si > 2 erreurs-types */
const DRY = ['S', 'M', 'H'];
const mean = v => v.reduce((s, x) => s + x, 0) / v.length;

function doneAt(R, n, T) { const L = R.L[n] || []; let d = 0; while (d + 1 < L.length && L[d + 1]?.end != null && L[d + 1].end <= T) d++; return d; }
const clean = (R, n, l) => { const a = R.L[n]?.[l]; return a && l > 1 && Number.isFinite(a.dur) && !a.out && !R.isPitLap(n, l) && !R.lapNeutral(n, l); };

export function trends(R, T, P = TP) {
  const cars = R.D.map(d => ({ n: d.n, d, done: doneAt(R, d.n, T) })).filter(c => c.done > 0);
  const lead = Math.max(0, ...cars.map(c => c.done)); if (!lead) return null;
  cars.forEach(c => c.t = R.L[c.n][c.done].end);
  /* abandon : plus de tour bouclé depuis 3 min alors que la course continue */
  const run = cars.filter(c => !(T - c.t > 180 && c.done < R.N));
  run.sort((a, b) => (b.done - a.done) || (a.t - b.t));
  const over = lead >= R.N;

  /* ---- 1) rattrapages entre voisins (même tour) ---- */
  const pairs = [];
  for (let i = 1; i < run.length; i++) { const A = run[i - 1], B = run[i]; if (A.done !== B.done) continue;
    const L = B.done, gap = B.t - A.t, d = [];
    for (let l = L; l > 1 && d.length < P.K; l--) if (clean(R, A.n, l) && clean(R, B.n, l)) d.push(R.L[B.n][l].dur - R.L[A.n][l].dur);
    const row = { a: A.n, b: B.n, gap, n: d.length, lap: L };
    if (d.length >= P.MIN) { const m = mean(d), sd = Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0) / (d.length - 1)), se = sd / Math.sqrt(d.length);
      row.rate = m; row.se = se; row.sure = Math.abs(m) > P.SIG * se;
      /* B revient (m < 0) : tour où l'écart passe sous 1 s, si les rythmes restent ceux mesurés */
      if (row.sure && m < 0 && gap > P.NEAR) { const k = (gap - P.NEAR) / -m; row.at = L + Math.ceil(k);
        const fast = -(m - 2 * se), slow = -(m + 2 * se); /* fourchette : ± 2 erreurs-types */ row.atLo = L + Math.ceil((gap - P.NEAR) / fast); row.atHi = slow > 0 ? L + Math.ceil((gap - P.NEAR) / slow) : null; } }
    /* depuis combien de tours B est à moins d'1 s */
    if (gap <= P.NEAR) { let k = 0; for (let l = L; l > 1; l--) { const ea = R.L[A.n]?.[l]?.end, eb = R.L[B.n]?.[l]?.end; if (ea == null || eb == null || eb - ea > P.NEAR || eb < ea) break; k++; } row.near = k; }
    pairs.push(row); }

  /* ---- 2) arrêts ---- */
  const longest = { S: null, M: null, H: null }; /* plus long relais terminé par un arrêt avant T, par pneu */
  for (const d of R.D) { const sts = R.ST[d.n] || [], pits = (R.PIT[d.n] || []).filter(p => p.out <= T);
    sts.forEach((s, i) => { const nx = sts[i + 1]; if (!nx || !DRY.includes(s.c) || !pits.some(p => p.lap === nx.from - 1 || p.lap === nx.from)) return;
      const len = s.age0 + (nx.from - s.from); if (!longest[s.c] || len > longest[s.c].len) longest[s.c] = { len, n: d.n, laps: nx.from - s.from }; }); }
  const nStops = Object.values(R.PIT).flat().filter(p => p.out <= T && !R.lapNeutral?.(0, p.lap)).length, nAll = Object.values(R.PIT).flat().filter(p => p.out <= T).length;
  if (R._plN !== nAll) { R.pitLoss = F1.measurePitLoss(R, T); R._plN = nAll; }
  const loss = nStops >= 3 && Number.isFinite(R.pitLoss?.green) ? R.pitLoss.green : null;
  const gapNow = {}; run.forEach(c => { const g = F1.gapAt(R, c.n, T); gapNow[c.n] = typeof g === 'number' ? g : null; });
  const tyres = run.map(c => { const pitsDone = (R.PIT[c.n] || []).filter(p => p.inn <= T), lapKnown = pitsDone.some(p => p.lap >= c.done) ? c.done + 1 : c.done;
    const sts = (R.ST[c.n] || []).filter(s => s.from <= lapKnown), st = sts[sts.length - 1]; if (!st) return null;
    const used = new Set(sts.map(s => s.c)), age = st.age0 + Math.max(0, c.done - st.from + 1), inPit = pitsDone.some(p => p.out > T);
    const row = { n: c.n, c: st.c, age, used: [...used], must: DRY.includes(st.c) && used.size < 2 && !over, stops: pitsDone.length, inPit, longest: longest[st.c] };
    /* place à la sortie s'il s'arrêtait maintenant : son écart au leader + perte mesurée, comparé aux écarts des autres */
    if (loss != null && gapNow[c.n] != null && !inPit) { const t = gapNow[c.n] + loss; let p = 1, ahead = null, behind = null;
      run.forEach(o => { if (o.n === c.n || gapNow[o.n] == null) return; if (gapNow[o.n] < t) { p++; if (!ahead || gapNow[o.n] > gapNow[ahead]) ahead = o.n; } else if (!behind || gapNow[o.n] < gapNow[behind]) behind = o.n; });
      row.rejoin = { p, ahead, behind, margin: [ahead != null ? t - gapNow[ahead] : null, behind != null ? gapNow[behind] - t : null] }; }
    return row; }).filter(Boolean);
  return { lap: lead, N: R.N, over, order: run.map(c => c.n), pairs, tyres, loss, nStops, pen: penalties(R, T) };
}

/* pénalités et enquêtes annoncées par la direction de course avant T (messages officiels) */
export function penalties(R, T) {
  const time = {}, drive = {}, inv = {};
  for (const m of R.rc || []) { if (m.at > T) break; const car = +(m.msg.match(/FOR CAR (\d+)/)?.[1] || m.msg.match(/CAR (\d+)/)?.[1] || 0); if (!car) continue;
    if (!/STEWARDS/.test(m.msg)) continue;
    const sec = +(m.msg.match(/(\d+) SECOND TIME PENALTY/)?.[1] || 0);
    if (/PENALTY SERVED/.test(m.msg)) { if (sec) time[car] = Math.max(0, (time[car] || 0) - sec); else if (/DRIVE THROUGH|STOP/.test(m.msg)) drive[car] = Math.max(0, (drive[car] || 0) - 1); delete inv[car]; continue; }
    if (sec) { time[car] = (time[car] || 0) + sec; delete inv[car]; continue; }
    if (/DRIVE THROUGH PENALTY|STOP\/GO PENALTY|STOP AND GO/.test(m.msg)) { drive[car] = (drive[car] || 0) + 1; delete inv[car]; continue; }
    if (/NO FURTHER|NO ACTION/.test(m.msg)) { delete inv[car]; continue; }
    if (/UNDER INVESTIGATION|WILL BE INVESTIGATED|NOTED/.test(m.msg)) inv[car] = { after: /AFTER THE RACE/.test(m.msg), what: m.msg.replace(/^FIA STEWARDS: /, '').replace(/ - /, ' — ').slice(0, 120), lap: m.lap }; }
  return { time, drive, inv };
}

export default { trends, penalties, TP };
