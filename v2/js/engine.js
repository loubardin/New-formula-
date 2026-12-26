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
    /* tour absent des données : reconstitué entre la fin du précédent et le début du suivant (temps total seulement, secteurs inconnus) */
    for (let l = 2; l < arr.length; l++) if (!arr[l] && arr[l - 1] && arr[l + 1]?.st != null) { const st = arr[l - 1].end ?? null;
      arr[l] = { st, end: arr[l + 1].st, dur: st != null ? arr[l + 1].st - st : null, s: [null, null, null], out: false, filled: true }; }
    /* trous d'OpenF1 (début de tour manquant) : on le déduit du tour suivant (début du tour d'après − sa durée) */
    for (let l = arr.length - 2; l >= 1; l--) { const a1 = arr[l], b = arr[l + 1], c = arr[l + 2];
      if (b && b.st == null && c?.st != null && Number.isFinite(b.dur)) b.st = c.st - b.dur;
      if (a1 && a1.end == null && b?.st != null) a1.end = b.st;
      if (b && b.end == null && b.st != null && Number.isFinite(b.dur)) b.end = b.st + b.dur; }
    arr.forEach(x => { if (x && x.dur == null && x.st != null && x.end != null) x.dur = x.end - x.st; });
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
  const isPitLap = (n, l) => (PIT[n] || []).some(p => Math.abs(p.lap - l) <= 1); /* le numéro de tour de l'arrêt varie selon les courses dans OpenF1 : tour d'avant, du stand et d'après écartés */
  const MED = []; for (let l = 1; l <= N; l++) MED[l] = median(D.map(d => isPitLap(d.n, l) ? NaN : L[d.n]?.[l]?.dur));
  const medSec = []; for (let l = 1; l <= N; l++) { medSec[l] = [0, 1, 2].map(k => median(D.map(d => isPitLap(d.n, l) ? NaN : L[d.n]?.[l]?.s?.[k]))); }

  return { sk, t0, D, byN, L, N, end, ST, PIT, NEU, neutralAt, lapNeutral, PS, GS, result, grid, radios, MED, medSec, isPitLap,
    rc: rcRaw.map(x => ({ at: S(x.date), lap: x.lap_number, msg: (x.message || '').toUpperCase() })).sort((a, b) => a.at - b.at),
    /* météo (chaque minute) et dépassements officiels d'OpenF1, s'ils ont été chargés */
    weather: (src.weather || []).map(w => ({ at: S(w.date), rain: +w.rainfall || 0, track: w.track_temperature, air: w.air_temperature })).sort((a, b) => a.at - b.at),
    overtakes: (src.overtakes || []).map(o => ({ at: S(o.date), by: o.overtaking_driver_number, on: o.overtaken_driver_number, pos: o.position })).sort((a, b) => a.at - b.at),
    TEND: Math.max(...D.map(d => end(d.n, L[d.n]?.length - 1) || 0)) };
}

/* coût d'un arrêt, mesuré sur la piste : écart au leader en fin du tour d'avant l'entrée → fin du tour de sortie.
   Arrêts du leader dans l'intervalle exclus. Classé « sous neutralisation » si la VSC/SC couvre l'arrêt. */
function measurePitLoss(R, T = Infinity) { const out = { green: [], neutral: [] };
  R.D.forEach(d => (R.PIT[d.n] || []).forEach(p => { if (!(p.out <= T)) return; const tA = R.end(d.n, p.lap - 1), tB = R.end(d.n, p.lap + 1); if (tA == null || tB == null || p.lap < 2) return;
    const lead = t => { let best = null, bg = Infinity; R.D.forEach(o => { const g = gapAt(R, o.n, t); if (g === 0 || (typeof g === 'number' && g < bg && g < 0.05)) { bg = g; best = o.n; } }); return best; };
    const lA = lead(tA), lB = lead(tB); if (lA == null || lA !== lB || lA === d.n) return;
    if ((R.PIT[lA] || []).some(q => q.out > tA - 30 && q.inn < tB)) return;
    const gA = gapAt(R, d.n, tA), gB = gapAt(R, d.n, tB); if (typeof gA !== 'number' || typeof gB !== 'number') return;
    const neu = R.NEU.some(z => z.a < p.out + 5 && z.b > p.inn - 5); (neu ? out.neutral : out.green).push(gB - gA); }));
  /* ralentissement sous neutralisation : secteurs entièrement couverts, comparés au même secteur du même pilote sur ses 3 derniers tours normaux */
  const ratios = [];
  R.NEU.filter(z => z.type !== 'RED' && z.b <= T).forEach(z => R.D.forEach(d => { const a = R.L[d.n] || [];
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

function secEnds(R, n, l) { const a = R.L[n]?.[l]; if (!a || a.st == null) return null; let t = a.st; return a.s.map(x => Number.isFinite(x) ? (t += x) : null); }

/* gain des pneus neufs, mesuré sur les arrêts déjà faits : 2 premiers tours lancés du nouveau relais − 3 derniers de l'ancien */
function freshGain(R, T) {
  if (!R._fg) { R._fg = []; const ok = (n, l) => { const x = R.L[n]?.[l]; return x && Number.isFinite(x.dur) && l >= 2 && !R.isPitLap(n, l) && !R.lapNeutral(n, l); };
    R.D.forEach(d => (R.PIT[d.n] || []).forEach(p => { const old = [], nw = []; for (let l = p.lap - 3; l < p.lap; l++) if (ok(d.n, l)) old.push(R.L[d.n][l].dur);
      for (let l = p.lap + 2; l <= p.lap + 3; l++) if (ok(d.n, l)) nw.push(R.L[d.n][l].dur);
      if (old.length >= 2 && nw.length >= 2) R._fg.push({ at: R.L[d.n][p.lap + 3]?.end ?? Infinity, g: median(nw) - median(old) }); })); }
  const known = R._fg.filter(x => x.at <= T); return known.length >= 3 ? { g: median(known.map(x => x.g)), n: known.length } : null;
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
      pace: R.M ? R.M.pace(d.n, T) : null, wear: R.M ? R.M.wear(d.n, T) : null }; }).filter(r => !r.out && r.pos != null);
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
    /* duel : ce que B reprend (−) ou perd (+) par tour sur A. Combinaison validée sur la 2e moitié d'Abu Dhabi
       (erreur à 3 tours 0,73 s contre 0,89 s pour « écart constant ») : 0,4 × pente de l'écart aux 9 dernières lignes de secteur
       + 0,2 × différence de rythme estimé (modèle). Annoncé seulement si la pente est nette (> 2 erreurs-types) et de même sens que le rythme. */
    r.trend = null; r.duel = null;
    if (ah && R.M) { const du = R.M.duel(r.n, ah.n, T, R.M.P.LINES); r.duel = du;
      if (du?.rate != null) { const pB = r.pace, pA = ah.pace, dp = pB?.ready && pA?.ready ? pB.lapNow - pA.lapNow : null;
        r.trend = dp != null ? R.M.P.W_RATE * du.rate + R.M.P.W_PACE * dp : (R.M.P.W_RATE + R.M.P.W_PACE) * du.rate;
        r.trendSure = Math.abs(du.rate) > 2 * du.rateSE && (dp == null || Math.sign(dp) === Math.sign(du.rate)); } } });
  /* rythme de chacun : faits (écart au rythme prévu de son relais, avec la certitude) + cause probable */
  rows.forEach((r, i) => { const p = r.pace; r.self = null; if (!p?.ready || r.inPit) return;
    const word = p.pFaster > R.M.P.SURE ? 'plus rapide' : p.pSlower > R.M.P.SURE ? 'plus lent' : 'au rythme';
    let cause = '';
    if (word === 'plus lent') { const behind = rows[i + 1];
      if (r.duel && r.duel.gap < 1.0) cause = 'air sale';
      else if (r.wear?.drop > 0.08) cause = 'décroche';
      else if (p.incidents) cause = 'incident';
      else if (!behind || behind.iv == null || behind.iv > 2) cause = 'ralentit seul'; }
    r.self = { word, v: p.u, prob: word === 'plus rapide' ? p.pFaster : word === 'plus lent' ? p.pSlower : 1 - p.pFaster - p.pSlower, cause }; });
  const neu = R.neutralAt(T); R.pitLoss ??= measurePitLoss(R, T);
  const loss = neu && Number.isFinite(R.pitLoss.neutral) ? R.pitLoss.neutral : R.pitLoss.green;
  /* « s'il s'arrêtait maintenant » : place de ressortie */
  rows.forEach(r => { if (r.gapNum == null || r.inPit) return; const g = r.gapNum + loss; let p = 1; rows.forEach(o => { if (o !== r && o.gapNum != null && o.gapNum < g) p++; }); r.rejoin = p; });
  /* undercut : s'il s'arrête maintenant et que la voiture devant reste un tour de plus en pneus usés.
     Gain d'un tour en pneus neufs = mesuré sur les arrêts déjà faits dans CETTE course (≥ 3), sinon pas d'estimation. */
  const fg = freshGain(R, T), over = T >= flagAt;
  if (over || neu) rows.forEach(r => { r.trendSure = false; }); /* neutralisation ou course finie : pas de tendance de duel */
  /* gain d'un tour en pneus neufs : mesuré sur les arrêts de cette course (≥ 3), sinon estimé par l'usure déjà accumulée
     par le pilote (dérive de son relais × âge des pneus, au moins 0,3 s) — indiqué comme tel */
  const lapsLeft = R.N - (leader ? leader.done : 0);
  if (!neu && !over && lapsLeft > 10) rows.forEach(r => { const a = r.ahead; if (!a || r.iv == null || r.iv > 3 || r.inPit || a.inPit || !r.pace?.ready || !a.pace?.ready) return;
    const ageB = r.tyre?.age ?? 0, ageA = a.tyre?.age ?? 0; if (ageB < 8 || ageA < 8 || !(r.mustStop || ageB >= 12)) return;
    const g = fg ? fg.g : -Math.max(0.3, (r.wear?.b ?? 0.05) * (ageB - 2)), src = fg ? `${fg.n} arrêts mesurés` : 'usure de ses pneus';
    const adv = a.pace.lapNow - (r.pace.lapNow + g); r.undercut = { adv, margin: adv - r.iv, src }; });
  return { T, rows, leader, lap: leader ? Math.min(R.N, leader.done + 1) : 1, neu, loss, freshGain: fg };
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
  const done = fin && T >= fin.at; if (done) return H.sort((a, b) => b.w - a.w);
  /* duels : seulement si la pente est nette (> 2 erreurs-types) ; la cause vient du rythme de chacun */
  s.rows.forEach(r => { if (!r.ahead || r.iv == null || r.trend == null || !r.trendSure || r.inPit || r.ahead.inPit) return;
    if (r.iv < 3 && r.trend < -0.15) { const k = r.iv > 1 ? Math.ceil((r.iv - 1) / -r.trend) : 0;
      const why = r.self?.word === 'plus rapide' ? `${c(r)} plus rapide que prévu` : r.ahead.self?.word === 'plus lent' ? `${c(r.ahead)} plus lent que prévu${r.ahead.self.cause ? ' (' + r.ahead.self.cause + ')' : ''}` : '';
      H.push({ kind: 'duel', w: 70 - r.pos * 2, n: r.n, text: `${c(r)} reprend ${f(-r.trend)} s/tour à ${c(r.ahead)}`, sub: `${why ? why + ' · ' : ''}écart ${f(r.iv)} s${k ? ' · sous la seconde dans ~' + k + ' tour' + (k > 1 ? 's' : '') : ' · à portée'}` }); } });
  /* rythme : le plus rapide en piste en ce moment (rythme estimé du tour, pas un seul tour chanceux) */
  const ready = s.rows.filter(r => r.pace?.ready && !r.inPit).sort((a, b) => a.pace.lapNow - b.pace.lapNow);
  if (ready.length > 3) { const [a, b] = ready; if (b.pace.lapNow - a.pace.lapNow > 0.2) H.push({ kind: 'fast', w: 40, n: a.n, text: `${c(a)} est le plus rapide en piste`, sub: `rythme ${lapClock(a.pace.lapNow)} · ${f(b.pace.lapNow - a.pace.lapNow)} s/tour de mieux que ${c(b)}` }); }
  /* plus lent que prévu (top 10), avec la cause probable */
  const slow = s.rows.filter(r => r.self?.word === 'plus lent' && r.pos <= 10).sort((a, b) => b.self.v - a.self.v)[0];
  if (slow) H.push({ kind: 'hurt', w: 35, n: slow.n, text: `${c(slow)} plus lent que prévu : +${f(slow.self.v)} s/tour`, sub: `${slow.self.cause ? 'cause probable : ' + slow.self.cause + ' · ' : ''}${slow.tyre ? NAMES[slow.tyre.c] + ' de ' + slow.tyre.age + ' tours' : ''}` });
  /* décrochage des pneus */
  const drop = s.rows.filter(r => r.wear?.drop > 0.08 && r.pos <= 10 && !r.inPit).sort((a, b) => b.wear.drop - a.wear.drop)[0];
  if (drop) H.push({ kind: 'hurt', w: 30, n: drop.n, text: `${c(drop)} : les pneus décrochent`, sub: `perd ${f(drop.wear.recent, 2)} s/tour sur 5 tours (relais : ${f(drop.wear.b, 2)}) · ${drop.tyre ? NAMES[drop.tyre.c] + ' de ' + drop.tyre.age + ' tours' : ''}` });
  /* undercut possible */
  const uc = s.rows.filter(r => r.undercut?.margin > 0.3).sort((a, b) => b.undercut.margin - a.undercut.margin)[0];
  if (uc) H.push({ kind: 'strat', w: 45, n: uc.n, text: `Undercut possible : ${c(uc)} sur ${c(uc.ahead)}`, sub: `écart ${f(uc.iv)} s · un tour en pneus neufs lui ferait gagner ≈${f(uc.undercut.adv)} s (estimation : ${uc.undercut.src})` });
  return H.sort((a, b) => b.w - a.w);
}
const lapClock = x => { const m = Math.floor(x / 60), r = x - m * 60; return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1).replace('.', ','); };
const lapOf = (R, n, t) => { const a = R.L[n] || []; for (let l = 1; l < a.length; l++) if (a[l]?.end != null && a[l].end >= t) return l; return a.length - 1; };
const NAMES = { S: 'Tendres', M: 'Mediums', H: 'Durs', I: 'Intermédiaires', W: 'Pluie', '?': '?' };
const nthFr = p => p === 1 ? '1er' : p + 'e';
const clock = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };

export const F1 = { build, state, events, headlines, gapAt, measurePitLoss, lapOf, median, NAMES, nthFr, clock };
export default F1;
