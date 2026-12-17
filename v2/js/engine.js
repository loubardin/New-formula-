/* Moteur d'analyse d'une course, à partir des seules réponses OpenF1.
   Entrée : { drivers, laps, pit, race_control, stints, position, intervals, session_result, team_radio, grid }.
   Toutes les heures sont en secondes depuis t0 = départ du tour 1. state(R, T) ne lit rien après T. */
const median = a => { const b = a.filter(Number.isFinite).sort((x, y) => x - y), m = b.length >> 1;
  return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
const CMP = { SOFT: 'S', MEDIUM: 'M', HARD: 'H', INTERMEDIATE: 'I', WET: 'W' };

function build(src, sk) {
  const ms = d => Date.parse(d);
  const drivers = src.drivers || [], lapsRaw = src.laps || [], pitsRaw = src.pit || [], rcRaw = src.race_control || [],
    stRaw = src.stints || [], posRaw = src.position || [], ivRaw = src.intervals || [], resRaw = src.session_result || [],
    radRaw = src.team_radio || [], gridRaw = src.grid || [];

  let t0 = Infinity;
  lapsRaw.forEach(l => { if (l.lap_number === 1 && l.date_start) t0 = Math.min(t0, ms(l.date_start)); });
  const S = d => (ms(d) - t0) / 1000;

  /* pilotes ; le second de l'équipe (numéro le plus grand) est dessiné creux */
  const D = [], byN = {}, seen = new Set();
  drivers.forEach(d => { if (seen.has(d.driver_number)) return; seen.add(d.driver_number);
    const o = { n: d.driver_number, code: d.name_acronym, team: d.team_name, col: '#' + (d.team_colour || '888888'), second: false };
    D.push(o); byN[o.n] = o; });
  const teams = {}; D.forEach(d => (teams[d.team] ??= []).push(d));
  Object.values(teams).forEach(a => { if (a.length > 1) a.sort((x, y) => x.n - y.n)[1].second = true; });

  /* tours : fin = début du tour suivant, sinon début + durée */
  const L = {}; let N = 0;
  const by = {}; lapsRaw.forEach(l => (by[l.driver_number] ??= []).push(l));
  for (const [n, a] of Object.entries(by)) {
    a.sort((x, y) => x.lap_number - y.lap_number); const arr = [];
    a.forEach((l, i) => { const nx = a[i + 1]; let e = null;
      if (nx && nx.date_start && nx.lap_number === l.lap_number + 1) e = S(nx.date_start);
      else if (l.date_start && l.lap_duration) e = S(l.date_start) + l.lap_duration;
      arr[l.lap_number] = { st: l.date_start ? S(l.date_start) : null, end: e, dur: l.lap_duration ?? null,
        s: [l.duration_sector_1, l.duration_sector_2, l.duration_sector_3], out: !!l.is_pit_out_lap };
      N = Math.max(N, l.lap_number); });
    L[n] = arr; }
  const end = (n, l) => l <= 0 ? 0 : (L[n]?.[l]?.end ?? null);

  /* relais (pneus) */
  const ST = {}; stRaw.forEach(s => (ST[s.driver_number] ??= []).push({ c: CMP[s.compound] || '?', from: s.lap_start, to: s.lap_end, age0: s.tyre_age_at_start || 0 }));
  Object.values(ST).forEach(a => a.sort((x, y) => x.from - y.from));

  /* arrêts : la date OpenF1 = SORTIE de la voie des stands ; entrée = sortie − durée dans la voie */
  const PIT = {}; pitsRaw.forEach(p => { const out = S(p.date), lane = p.lane_duration ?? p.pit_duration ?? null;
    (PIT[p.driver_number] ??= []).push({ lap: p.lap_number, out, inn: lane ? out - lane : out - 22, lane, stop: p.stop_duration ?? null }); });
  Object.values(PIT).forEach(a => a.sort((x, y) => x.out - y.out));

  /* neutralisations (VSC / SC / rouge) depuis la direction de course */
  const NEU = []; let open = null;
  rcRaw.slice().sort((a, b) => a.date < b.date ? -1 : 1).forEach(x => { const m = (x.message || '').toUpperCase(), t = S(x.date);
    if (/VSC DEPLOYED|VIRTUAL SAFETY CAR DEPLOYED/.test(m)) open = { type: 'VSC', a: t, lap: x.lap_number };
    else if (/SAFETY CAR DEPLOYED/.test(m)) open = { type: 'SC', a: t, lap: x.lap_number };
    else if (/\bRED FLAG\b/.test(m) || (x.flag || '').toUpperCase() === 'RED') open = { type: 'RED', a: t, lap: x.lap_number };
    else if (open && /(VSC ENDING|SAFETY CAR IN THIS LAP|GREEN|RESUME)/.test(m)) { open.b = t + (open.type === 'VSC' ? 12 : 0); NEU.push(open); open = null; } });
  if (open) { open.b = open.a + 300; NEU.push(open); }
  const neutralAt = t => NEU.find(z => t >= z.a && t <= z.b) || null;
  const lapNeutral = (n, l) => { const a = L[n]?.[l]; if (!a || a.st == null || a.end == null) return false; return NEU.some(z => z.a < a.end && z.b > a.st); };

  /* séries horodatées */
  const PS = {}, GS = {};
  posRaw.forEach(p => (PS[p.driver_number] ??= []).push([S(p.date), p.position]));
  ivRaw.forEach(x => { const g = x.gap_to_leader; (GS[x.driver_number] ??= []).push([S(x.date), typeof g === 'number' ? g : (g == null ? null : String(g))]); });
  [PS, GS].forEach(o => Object.values(o).forEach(a => a.sort((x, y) => x[0] - y[0])));

  const result = {}; resRaw.forEach(r => result[r.driver_number] = r);
  const grid = {}; gridRaw.forEach(g => grid[g.driver_number] = g.position);
  const radios = radRaw.map(r => ({ n: r.driver_number, at: S(r.date), url: r.recording_url })).filter(r => r.at > -60);

  /* temps de référence par tour (médiane du peloton, tours d'arrêt exclus) */
  const isPitLap = (n, l) => (PIT[n] || []).some(p => p.lap === l || p.lap + 1 === l);
  const MED = []; for (let l = 1; l <= N; l++) MED[l] = median(D.map(d => isPitLap(d.n, l) ? NaN : L[d.n]?.[l]?.dur));
  const medSec = []; for (let l = 1; l <= N; l++) { medSec[l] = [0, 1, 2].map(k => median(D.map(d => isPitLap(d.n, l) ? NaN : L[d.n]?.[l]?.s?.[k]))); }

  return { sk, t0, D, byN, L, N, end, ST, PIT, NEU, neutralAt, lapNeutral, PS, GS, result, grid, radios, MED, medSec, isPitLap,
    rc: rcRaw.map(x => ({ at: S(x.date), lap: x.lap_number, msg: (x.message || '').toUpperCase() })).sort((a, b) => a.at - b.at),
    TEND: Math.max(...D.map(d => end(d.n, L[d.n]?.length - 1) || 0)) };
}

/* coût d'un arrêt, mesuré sur la piste : écart au leader en fin du tour d'avant l'entrée → fin du tour de sortie.
   Arrêts du leader dans l'intervalle exclus. Classé « sous neutralisation » si la VSC/SC couvre l'arrêt. */
function measurePitLoss(R) { const out = { green: [], neutral: [] };
  R.D.forEach(d => (R.PIT[d.n] || []).forEach(p => { const tA = R.end(d.n, p.lap - 1), tB = R.end(d.n, p.lap + 1); if (tA == null || tB == null || p.lap < 2) return;
    const lead = t => { let best = null, bg = Infinity; R.D.forEach(o => { const g = gapAt(R, o.n, t); if (g === 0 || (typeof g === 'number' && g < bg && g < 0.05)) { bg = g; best = o.n; } }); return best; };
    const lA = lead(tA), lB = lead(tB); if (lA == null || lA !== lB || lA === d.n) return;
    if ((R.PIT[lA] || []).some(q => q.out > tA - 30 && q.inn < tB)) return;
    const gA = gapAt(R, d.n, tA), gB = gapAt(R, d.n, tB); if (typeof gA !== 'number' || typeof gB !== 'number') return;
    const neu = R.NEU.some(z => z.a < p.out + 5 && z.b > p.inn - 5); (neu ? out.neutral : out.green).push(gB - gA); }));
  /* ralentissement sous neutralisation : secteurs entièrement couverts, comparés au même secteur du même pilote sur ses 3 derniers tours normaux */
  const ratios = [];
  R.NEU.filter(z => z.type !== 'RED').forEach(z => R.D.forEach(d => { const a = R.L[d.n] || [];
    for (let l = 2; l < a.length; l++) { const e = secEnds(R, d.n, l); if (!e) continue; let t = a[l].st;
      for (let k = 0; k < 3; k++) { const x = a[l].s[k], st = t; t = e[k] ?? t; if (!Number.isFinite(x) || st < z.a || e[k] > z.b - 12) continue;
        const base = median([1, 2, 3].map(j => l - j).filter(j => j > 1 && !R.isPitLap(d.n, j) && !R.lapNeutral(d.n, j)).map(j => a[j]?.s?.[k]));
        if (Number.isFinite(base)) ratios.push(x / base); } } }));
  const ratio = median(ratios), green = median(out.green);
  /* modèle : le temps perdu dans la voie des stands se mesure face à des voitures qui roulent ratio fois moins vite */
  const model = Number.isFinite(ratio) && ratio > 1 ? green / ratio : NaN;
  return { green, neutral: model, measuredNeutral: median(out.neutral), ratio, nRatio: ratios.length, nGreen: out.green.length, nNeutral: out.neutral.length, all: out }; }

const lastAt = (a, T) => { if (!a || !a.length || a[0][0] > T) return null; let lo = 0, hi = a.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m][0] <= T) lo = m; else hi = m - 1; } return lo; };

/* écart au leader à T, interpolé entre deux mesures numériques */
function gapAt(R, n, T) { const a = R.GS[n]; let i = lastAt(a, T); if (i == null) return null;
  while (i > 0 && a[i][1] == null && T - a[i - 1][0] < 30) i--; const p = a[i]; if (T - p[0] > 120) return null;
  if (typeof p[1] !== 'number') return p[1]; const q = a[i + 1]; if (q && typeof q[1] === 'number' && q[0] - p[0] < 12 && q[0] <= T + 12) {
    const f = Math.min(1, Math.max(0, (T - p[0]) / (q[0] - p[0]))); return p[1] + (q[1] - p[1]) * f; } return p[1]; }

/* rythme : 3 derniers secteurs bouclés avant T, face à la médiane du peloton sur ces mêmes secteurs */
function secEnds(R, n, l) { const a = R.L[n]?.[l]; if (!a || a.st == null) return null; let t = a.st; return a.s.map(x => Number.isFinite(x) ? (t += x) : null); }
function lastSectors(R, n, T, count, skip) { const out = []; const lapsN = R.L[n]?.length || 0;
  for (let l = lapsN - 1; l >= 2 && out.length < count; l--) { if (R.isPitLap(n, l) || R.lapNeutral(n, l)) { if (skip) continue; else break; }
    const e = secEnds(R, n, l); if (!e) continue; for (let k = 2; k >= 0 && out.length < count; k--) { if (e[k] == null || e[k] > T) continue;
      const x = R.L[n][l].s[k], m = R.medSec[l][k]; if (Number.isFinite(x) && Number.isFinite(m)) out.push({ l, k, d: x - m }); } }
  return out; }
function paceNow(R, n, T) { const s = lastSectors(R, n, T, 3, true); return s.length === 3 ? s.reduce((u, v) => u + v.d, 0) : null; }
/* état face à lui-même, SECTEUR PAR SECTEUR, sur le dernier tour glissant (mis à jour à chaque fin de secteur, ~30 s) :
   - les 3 derniers secteurs bouclés (S1, S2, S3 dans un ordre quelconque = un tour complet) ;
   - chacun comparé au MÊME secteur sur ses 5 tours précédents du même relais (médiane) — jamais au peloton ;
   - exclus : tour de sortie des stands et le suivant (pic des pneus neufs), tours d'arrêt, secteurs sous neutralisation ;
   - assurance : on ne conclut que si l'écart dépasse le bruit normal de CE pilote (2 × sa dispersion sur ces secteurs)
     Verdict dès le premier secteur net (voir plus bas) : environ toutes les 30 s. */
function selfState(R, n, T) {
  const a = R.L[n] || [], lastPit = (R.PIT[n] || []).filter(p => p.out <= T).pop(), from = Math.max(2, lastPit ? lastPit.lap + 3 : 2);
  const valid = l => { const x = a[l]; return x && x.st != null && !R.isPitLap(n, l) && !R.lapNeutral(n, l); };
  /* fin de chaque secteur, robuste à un secteur manquant (OpenF1 en oublie parfois un) */
  const ends = l => { const x = a[l], [s1, s2, s3] = x.s, ok = Number.isFinite; const e3 = x.end, e2 = ok(s3) && e3 != null ? e3 - s3 : ok(s1) && ok(s2) ? x.st + s1 + s2 : null;
    const e1 = ok(s1) ? x.st + s1 : ok(s2) && e2 != null ? e2 - s2 : null; return [e1, e2, e3]; };
  /* pour chacun des 3 secteurs : sa dernière valeur bouclée (au plus 2 tours en arrière) = le dernier tour glissant */
  const cur = l0 => { let l = a.length - 1; while (l >= 1 && !(a[l]?.st != null && a[l].st <= T)) l--; return l; };
  const L0 = cur(), sec = [];
  for (let k = 0; k < 3; k++) { let found = null;
    for (let l = L0; l >= Math.max(from, L0 - 2) && !found; l--) { if (!a[l]) continue; const e = ends(l)[k]; if (e == null || e > T || !Number.isFinite(a[l].s[k])) continue; if (!valid(l)) return null; found = { l, k, x: a[l].s[k] }; }
    if (!found) return null;
    const ref = []; for (let j = found.l - 1; j >= from && ref.length < 5; j--) if (valid(j) && Number.isFinite(a[j].s[k])) ref.push(a[j].s[k]);
    if (ref.length < 3) return null; const m = median(ref), mad = median(ref.map(v => Math.abs(v - m))); sec.push({ k, d: found.x - m, sd: Math.max(.02, 1.4826 * mad), end: ends(found.l)[k] }); }
  /* du plus récent au plus ancien : on conclut dès qu'une fenêtre (1, 2 ou 3 secteurs) est nette,
     c.-à-d. au-delà de 2,5 × son bruit ET d'un seuil absolu (un secteur seul : 0,15 s en plus vite, 0,25 s en plus lent) */
  sec.sort((p, q) => q.end - p.end);
  const lapV = sec.reduce((u, z) => u + z.d, 0), lapNoise = Math.sqrt(sec.reduce((u, z) => u + z.sd * z.sd, 0));
  const NAME = ['S1', 'S2', 'S3'];
  for (let w = 1; w <= 3; w++) { const z = sec.slice(0, w), D = z.reduce((u, q) => u + q.d, 0), sd = Math.sqrt(z.reduce((u, q) => u + q.sd * q.sd, 0)) || .05;
    const same = z.filter(q => Math.sign(q.d) === Math.sign(D) && Math.abs(q.d) > .03).length;
    const fast = D < -Math.max(w === 3 ? .3 : .15 * w, 2.5 * sd), slow = D > Math.max(w === 3 ? .5 : .25 * w, 2.5 * sd);
    if ((fast || slow) && same >= Math.min(w, 2))
      return { v: lapV, noise: lapNoise, word: fast ? 'attaque' : 'souffre', since: w, d: D, where: w === 3 ? 'tour' : z.map(q => NAME[q.k]).join('+'), sectors: [0, 1, 2].map(k => sec.find(q => q.k === k).d) }; }
  return { v: lapV, noise: lapNoise, word: 'gère', since: 3, d: lapV, where: 'tour', sectors: [0, 1, 2].map(k => sec.find(q => q.k === k).d) };
}

/* état complet de la course à T */
function state(R, T) {
  const rows = R.D.map(d => { const a = R.L[d.n] || []; let done = 0; while (done + 1 < a.length && a[done + 1]?.end != null && a[done + 1].end <= T) done++;
    const pi = lastAt(R.PS[d.n], T), pos = pi == null ? null : R.PS[d.n][pi][1];
    const pits = (R.PIT[d.n] || []).filter(p => p.out <= T), inPit = (R.PIT[d.n] || []).find(p => p.inn <= T && T < p.out) || null;
    const lap = Math.min(R.N, done + 1), st = (R.ST[d.n] || []).filter(s => s.from <= lap).pop() || null;
    const used = new Set((R.ST[d.n] || []).filter(s => s.from <= lap).map(s => s.c));
    const res = R.result[d.n]; const totalLaps = res?.number_of_laps ?? (a.length - 1);
    const out = !!res?.dnf && done >= Math.max(0, totalLaps) && T > (totalLaps > 0 ? R.end(d.n, totalLaps) ?? 0 : 0) + 120;
    return { d, n: d.n, done, lap, pos, gap: gapAt(R, d.n, T), pits: pits.length, inPit, tyre: st ? { c: st.c, age: st.age0 + (lap - st.from) } : null,
      mustStop: used.size < 2 && !R.NEU.some(z => z.type === 'RED'), out, fresh: pits.length && lap <= pits[pits.length - 1].lap + 2,
      pace: paceNow(R, d.n, T), self: selfState(R, d.n, T) }; }).filter(r => !r.out && r.pos != null);
  /* juste après un arrêt, l'état face à soi-même compare des pneus neufs à des pneus usés : suspendu 2 tours */
  rows.forEach(r => { if (r.fresh || r.inPit) r.self = null; });
  /* ordre : écart au leader (le flux /position est en retard pendant les arrêts) ; voitures à un tour et plus ensuite, par place officielle */
  const key = r => typeof r.gap === 'number' ? r.gap : (r.pos === 1 ? 0 : 1e6 + r.pos);
  rows.sort((a, b) => key(a) - key(b) || a.pos - b.pos); rows.forEach((r, i) => r.pos = i + 1);
  /* après le drapeau : l'ordre officiel prime (arrivées serrées, pénalités ajoutées après la course) */
  const flagAt = (R.rc.find(x => /CHEQUERED/.test(x.msg)) || { at: Infinity }).at;
  if (T >= flagAt + 5 && Object.keys(R.result).length) {
    rows.forEach(r => { const o = R.result[r.n]; r.trackPos = r.pos; r.trackGap = typeof r.gap === 'number' ? r.gap : null; if (o?.position) { r.pos = o.position; if (typeof o.gap_to_leader === 'number') r.gap = o.gap_to_leader; else if (o.position === 1) r.gap = 0;
      if (o.position > r.trackPos) r.afterNote = `classé ${o.position}e · ${r.trackPos}e en piste`; } });
    rows.sort((a, b) => a.pos - b.pos); }
  const leader = rows[0];
  rows.forEach((r, i) => { r.gapNum = typeof r.gap === 'number' ? r.gap : null; if (i === 0) r.gapNum = 0;
    const ah = rows[i - 1]; r.ahead = ah || null; r.iv = ah && r.gapNum != null && ah.gapNum != null ? r.gapNum - ah.gapNum : null;
    /* tendance : écart avec la voiture devant, mesuré toutes les 5 s sur le dernier tour (≈ 90 s), pente convertie en s/tour.
       Mis à jour en continu. Rien si l'un des deux est passé au stand ou si la course était neutralisée dans la fenêtre. */
    r.trend = null; if (ah) { const lapT = R.MED[Math.max(2, Math.min(R.N, r.lap))] || 90, t0 = T - lapT, pts = [];
      const pitIn = n => (R.PIT[n] || []).some(p => p.out > t0 - 20 && p.inn < T);
      if (!pitIn(r.n) && !pitIn(ah.n) && !R.NEU.some(z => z.b > t0 && z.a < T) && t0 > 0) {
        for (let t = t0; t <= T; t += 5) { const g1 = gapAt(R, r.n, t), g0 = gapAt(R, ah.n, t); if (typeof g1 === 'number' && typeof g0 === 'number') pts.push([t, g1 - g0]); }
        if (pts.length >= 10) { const n = pts.length, mx = pts.reduce((u, p) => u + p[0], 0) / n, my = pts.reduce((u, p) => u + p[1], 0) / n;
          let sxy = 0, sxx = 0; pts.forEach(p => { sxy += (p[0] - mx) * (p[1] - my); sxx += (p[0] - mx) ** 2; }); r.trend = sxy / sxx * lapT; } } } });
  /* ralenti à moins de 1,2 s de la voiture devant : il est bloqué (air sale, pas d'ouverture), pas forcément usé */
  /* bloqué : il ralentit, collé à moins de 0,7 s de la voiture devant, et ne lui reprend rien (air sale, pas d'ouverture) */
  rows.forEach(r => { if (r.self?.word === 'souffre' && r.ahead && r.iv != null && r.iv < 0.7 && !(r.trend < -0.1) && !r.ahead.inPit) { r.self.word = 'bloqué'; r.self.behind = r.ahead.d.code; } });
  const neu = R.neutralAt(T); R.pitLoss ??= measurePitLoss(R);
  const loss = neu && Number.isFinite(R.pitLoss.neutral) ? R.pitLoss.neutral : R.pitLoss.green;
  /* « s'il s'arrêtait maintenant » : place de ressortie */
  rows.forEach(r => { if (r.gapNum == null || r.inPit) return; const g = r.gapNum + loss; let p = 1; rows.forEach(o => { if (o !== r && o.gapNum != null && o.gapNum < g) p++; }); r.rejoin = p; });
  return { T, rows, leader, lap: leader ? Math.min(R.N, leader.done + 1) : 1, neu, loss };
}

/* faits marquants, chacun à son heure */
function events(R) {
  const E = [], code = n => R.byN[n]?.code || n;
  R.D.forEach(d => (R.PIT[d.n] || []).forEach((p, i) => E.push({ at: p.out, lap: p.lap, kind: 'pit', n: d.n,
    text: `${code(d.n)} s'arrête (${i + 1}${i ? 'e' : 'er'} arrêt) · ${p.stop != null ? p.stop.toFixed(1).replace('.', ',') + ' s à l\'arrêt' : ''}`, long: p.stop != null && p.stop > 5 })));
  R.NEU.forEach(z => { E.push({ at: z.a, lap: z.lap, kind: 'neu', text: (z.type === 'VSC' ? 'Voiture de sécurité virtuelle' : z.type === 'SC' ? 'Voiture de sécurité' : 'Drapeau rouge') });
    E.push({ at: z.b, kind: 'neu', text: 'Course relancée' }); });
  R.rc.forEach(x => { let m;
    if ((m = x.msg.match(/(\d+) SECOND TIME PENALTY FOR CAR (\d+)/)) && !/SERVED/.test(x.msg)) E.push({ at: x.at, lap: x.lap, kind: 'pen', n: +m[2], text: `${code(+m[2])} : pénalité de ${m[1]} s` });
    else if ((m = x.msg.match(/PENALTY SERVED.*CAR (\d+)/))) E.push({ at: x.at, lap: x.lap, kind: 'pen', n: +m[1], text: `${code(+m[1])} purge sa pénalité` });
    else if (/CHEQUERED/.test(x.msg)) E.push({ at: x.at, lap: x.lap, kind: 'end', text: 'Drapeau à damier' }); });
  /* dépassements en piste : changement de place entre deux voitures hors voie des stands */
  const inPit = (n, t) => (R.PIT[n] || []).some(p => t >= p.inn - 8 && t <= p.out + 25);
  const cur = {}; const all = []; Object.entries(R.PS).forEach(([n, a]) => a.forEach(p => all.push([p[0], +n, p[1]]))); all.sort((a, b) => a[0] - b[0]);
  const held = (n, t, p) => { const a = R.PS[n]; const i = lastAt(a, t); for (let j = i + 1; j < a.length && a[j][0] < t + 10; j++) if (a[j][1] !== p) return false; return true; };
  const lastPass = {}, flag = (R.rc.find(x => /CHEQUERED/.test(x.msg)) || { at: Infinity }).at;
  all.forEach(([t, n, p]) => { const was = cur[n]; cur[n] = p; if (was == null || p >= was || t < 90) return;
    const victim = Object.keys(cur).map(Number).find(m => m !== n && cur[m] === p); if (!victim) return;
    if (inPit(n, t) || inPit(victim, t) || R.neutralAt(t) || t > flag || !held(n, t, p)) return;
    const k = n + '>' + victim; if (lastPass[k] && t - lastPass[k] < 60) return; lastPass[k] = t;
    E.push({ at: t, kind: 'pass', n, v: victim, text: `${code(n)} passe ${code(victim)} pour la ${p === 1 ? '1re' : p + 'e'} place` }); });
  R.radios.forEach(r => E.push({ at: r.at, kind: 'radio', n: r.n, url: r.url, text: `Radio ${code(r.n)}` }));
  return E.filter(e => e.at >= 0).sort((a, b) => a.at - b.at);
}

/* gros titres « en ce moment » : ce que la course dit à T, par ordre d'importance */
function headlines(R, s, E) {
  const H = [], f = (x, d = 1) => x.toFixed(d).replace('.', ','), T = s.T, c = r => r.d.code;
  const fin = E.find(e => e.kind === 'end');
  if (fin && T >= fin.at) { const [a, b] = s.rows; H.push({ kind: 'end', w: 120, n: a.n, text: `${c(a)} gagne${b && b.iv != null ? ' avec ' + f(b.iv) + ' s d\'avance sur ' + c(b) : ''}`, sub: 'Drapeau à damier · tour ' + R.N }); }
  E.filter(e => e.kind === 'pass' && e.at <= T && T - e.at < 100).forEach(e => { const r = s.rows.find(x => x.n === e.n); if (!r || r.pos > 10) return;
    H.push({ kind: 'pass', w: 80 - r.pos * 3 - (T - e.at) / 10, n: e.n, text: e.text, sub: 'Tour ' + (R.L[e.n] ? lapOf(R, e.n, e.at) : '') + ' · ' + clock(e.at) }); });
  if (s.neu) H.push({ kind: 'neu', w: 100, text: `${s.neu.type === 'VSC' ? 'VSC' : 'Voiture de sécurité'} : un arrêt coûte ≈${f(s.loss, 0)} s au lieu de ${f(R.pitLoss.green, 0)} s`, sub: `Peloton ${Math.round((R.pitLoss.ratio - 1) * 100)} % plus lent · fenêtre d'arrêt à prix réduit` });
  s.rows.filter(r => r.inPit).forEach(r => H.push({ kind: 'pit', w: 90 - r.pos, n: r.n, text: `${c(r)} dans la voie des stands`, sub: `${r.pits + 1}e arrêt · ressort vers la ${nthFr(r.rejoin || r.pos)} place` }));
  E.filter(e => e.kind === 'pit' && e.at <= T && T - e.at < 75).forEach(e => { const r = s.rows.find(x => x.n === e.n); if (!r) return;
    const ah = r.ahead, bh = s.rows[s.rows.indexOf(r) + 1];
    H.push({ kind: 'pit', w: 88 - r.pos, n: r.n, text: `${c(r)} ressort ${nthFr(r.pos)}${ah ? ', ' + (r.iv != null ? f(r.iv) + ' s ' : '') + 'derrière ' + c(ah) : ''}`, sub: `${r.tyre ? NAMES[r.tyre.c] : ''} neufs${bh && bh.iv != null ? ' · ' + c(bh) + ' à ' + f(bh.iv) + ' s derrière' : ''}` }); });
  s.rows.forEach(r => { if (!r.ahead || r.iv == null || r.trend == null || r.inPit || r.ahead.inPit) return;
    if (r.iv < 3 && r.trend < -0.15) { const k = r.iv > 1 ? Math.ceil((r.iv - 1) / -r.trend) : 0;
      const why = r.self?.word === 'attaque' ? `${c(r)} attaque` : r.ahead.self?.word === 'souffre' ? `${c(r.ahead)} ralentit` : r.ahead.self?.word === 'bloqué' ? `${c(r.ahead)} est bloqué` : '';
      H.push({ kind: 'duel', w: 70 - r.pos * 2, n: r.n, text: `${c(r)} revient sur ${c(r.ahead)} : ${f(-r.trend)} s/tour`, sub: `${why ? why + ' · ' : ''}Écart ${f(r.iv)} s${k ? ' · sous la seconde dans ~' + k + ' tour' + (k > 1 ? 's' : '') : ' · à portée'}` }); } });
  const fast = s.rows.filter(r => r.pace != null && !r.inPit).sort((a, b) => a.pace - b.pace)[0];
  if (fast && fast.pace < -0.3) H.push({ kind: 'fast', w: 40, n: fast.n, text: `${c(fast)} est le plus rapide en piste`, sub: `${f(-fast.pace)} s/tour plus vite que le peloton` });
  const hurt = s.rows.filter(r => r.self && r.self.word === 'souffre' && r.pos <= 10).sort((a, b) => b.self.v - a.self.v)[0];
  if (hurt) H.push({ kind: 'hurt', w: 35, n: hurt.n, text: `${c(hurt)} perd ${f(hurt.self.v)} s/tour sur son propre rythme`, sub: `${hurt.tyre ? NAMES[hurt.tyre.c] + ' de ' + hurt.tyre.age + ' tours' : ''}` });
  return H.sort((a, b) => b.w - a.w);
}
const lapOf = (R, n, t) => { const a = R.L[n] || []; for (let l = 1; l < a.length; l++) if (a[l]?.end != null && a[l].end >= t) return l; return a.length - 1; };
const NAMES = { S: 'Tendres', M: 'Mediums', H: 'Durs', I: 'Intermédiaires', W: 'Pluie', '?': '?' };
const nthFr = p => p === 1 ? '1er' : p + 'e';
const clock = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };

export const F1 = { build, state, events, headlines, gapAt, paceNow, selfState, measurePitLoss, lapOf, median, NAMES, nthFr, clock };
export default F1;
