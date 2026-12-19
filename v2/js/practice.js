/* Relais longs des essais libres du même week-end : mesures disponibles AVANT le départ.
   Un relais long = au moins 5 tours propres d'affilée sur le même pneu (ni tour de sortie, ni tour d'arrêt, < 105 % de la médiane du relais).
   - pente de chaque pneu : médiane des pentes (Theil-Sen) des relais longs ;
   - écart entre pneus : même pilote, deux relais longs sur des pneus différents, niveaux ramenés à pneu neuf ;
   Utilisé par la simulation seulement tant que la course n'a pas encore mesuré la même chose. */
const med = v => { const w = v.filter(Number.isFinite).sort((a, b) => a - b); return w.length ? w[w.length >> 1] : null; };
const theil = pts => { const sl = []; for (let i = 0; i < pts.length; i++) for (let k = i + 1; k < pts.length; k++) if (pts[k][0] !== pts[i][0]) sl.push((pts[k][1] - pts[i][1]) / (pts[k][0] - pts[i][0])); return med(sl); };
const C = { SOFT: 'S', MEDIUM: 'M', HARD: 'H' };

export function practiceRuns(sessions) {
  const runs = [];
  for (const { laps = [], stints = [] } of sessions) {
    const byN = {}; laps.forEach(l => (byN[l.driver_number] ??= []).push(l));
    for (const st of stints) { const c = C[st.compound]; if (!c) continue;
      const L = (byN[st.driver_number] || []).filter(l => l.lap_number >= st.lap_start && l.lap_number <= st.lap_end && !l.is_pit_out_lap && Number.isFinite(l.lap_duration))
        .sort((a, b) => a.lap_number - b.lap_number);
      if (L.length < 5) continue; const m = med(L.map(l => l.lap_duration));
      /* plus longue suite de tours consécutifs « normaux » (les tours lents de refroidissement coupent la suite) */
      let best = [], cur = [];
      for (const l of L) { const ok = l.lap_duration < 1.05 * m && (!cur.length || l.lap_number === cur[cur.length - 1].lap_number + 1); if (ok) cur.push(l); else { if (cur.length > best.length) best = cur; cur = l.lap_duration < 1.05 * m ? [l] : []; } }
      if (cur.length > best.length) best = cur;
      if (best.length >= 5) runs.push({ n: st.driver_number, c, pts: best.map(l => [(st.tyre_age_at_start || 0) + l.lap_number - st.lap_start, l.lap_duration]) }); } }
  const slope = {}, nRuns = {};
  for (const c of ['S', 'M', 'H']) { const v = runs.filter(r => r.c === c).map(r => theil(r.pts)); nRuns[c] = v.length; if (v.length >= 3) slope[c] = med(v); }
  /* niveau à pneu neuf de chaque relais, puis écarts entre pneus pour un même pilote */
  const lvl = r => slope[r.c] == null ? null : med(r.pts.map(p => p[1] - slope[r.c] * p[0]));
  const pair = {};
  const byN = {}; runs.forEach(r => (byN[r.n] ??= []).push(r));
  for (const n in byN) { const rs = byN[n]; for (let i = 0; i < rs.length; i++) for (let k = 0; k < rs.length; k++) { if (rs[i].c === rs[k].c) continue; const a = lvl(rs[i]), b = lvl(rs[k]); if (a == null || b == null) continue; (pair[rs[i].c + rs[k].c] ??= []).push(b - a); } }
  const off = {}; const ref = slope.M != null ? 'M' : ['S', 'H'].find(c => slope[c] != null); if (ref) off[ref] = 0;
  for (let it = 0; it < 3; it++) for (const k in pair) { if (pair[k].length < 2) continue; const [a, b] = k.split(''), v = med(pair[k]);
    if (off[a] != null && off[b] == null) off[b] = off[a] + v; else if (off[b] != null && off[a] == null) off[a] = off[b] - v; }
  return { slope, off, nRuns, runs: runs.length };
}
