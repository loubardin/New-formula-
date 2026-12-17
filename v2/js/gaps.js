/* Onglet Écarts (d'après le croquis) :
   - échelle LINÉAIRE et FIXE : 1 s = PX pixels partout, réglable en pinçant (deux doigts), retenue sur le téléphone ;
   - trait vertical = maintenant ; chaque voiture = un point à son écart réel avec le fantôme ;
   - à gauche, le vrai historique de chaque pilote sur la même échelle, mesuré par rapport à une voiture fantôme à rythme
     constant (voir ghost) : un dépassement ne redessine rien, une pente = un rythme, un arrêt = une marche (points jaunes) ;
   - à droite, une carte par pilote (écart devant / pneu / rythme), centrée sur son point si possible, sinon écartée et reliée.
   La vue défile verticalement ; les positions sont lissées dans le temps. */
import F1 from './engine.js';

const TYRE = { S: '#e8352b', M: '#f2c230', H: '#e9ecef', I: '#3fae49', W: '#2f7cf6', '?': '#999' };
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = (x, d = 1) => x.toFixed(d).replace('.', ',');
const COND = "'Barlow Condensed','Roboto Condensed','Arial Narrow','Liberation Sans Narrow',sans-serif";
const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };

export function GapsView(box, { onPick, onScrub } = {}) {
  const CARD_H = 52, GAP = 6, TOP = 64, PMIN = 3, PMAX = 120;
  /* Y0 = hauteur de l'écart 0 (leader) : laisse la place au-dessus pour les courbes passées devant le leader actuel (ses arrêts au stand) */
  let Y0 = TOP + 36, firstDraw = true;
  /* durée d'historique affichée : curseur à crans (1, 2, 3, 5, 10, 20 tours, course entière) ; décalage vers le passé en glissant */
  const SPANS = [1, 2, 3, 5, 10, 20, null].map(l => ({ id: l ? String(l) : 'all', short: l ? String(l) : 'Course', label: l ? l + (l > 1 ? ' tours' : ' tour') : 'Course entière', laps: l }));
  let span = store.get('ecarts-span') || '2', panT = 0, WIN = 180, maxPan = 0;
  if (!SPANS.some(v => v.id === span)) span = '2';
  /* plein écran : dès qu'on glisse vers le passé, les cartes s'effacent et les courbes prennent toute la largeur */
  let peek = false, fold = 0, foldAt = 0, foldRaf = 0, slider = null;
  const pickSpan = sx => { if (!slider) return; const i = Math.round((sx - slider.x0) / slider.step); const v = SPANS[Math.max(0, Math.min(SPANS.length - 1, i))];
    if (v.id !== span) { span = v.id; store.set('ecarts-span', span); } redraw(); };
  let PX = +store.get('ecarts-px') || 24; /* pixels par seconde */
  /* pilotes masqués (par leur code, retenu sur le téléphone) : retirés complètement, ni courbe ni carte */
  let hidden = new Set(); try { hidden = new Set(JSON.parse(store.get('ecarts-hide') || '[]')); } catch (e) {}
  const setHidden = h => { hidden = new Set(h); store.set('ecarts-hide', JSON.stringify([...hidden])); histKey = ''; redraw(); };
  const SM = {}; let hist = {}, histKey = '', last = null, hits = { cards: [], zoom: [] };
  /* support de dessin permanent : seul son contenu change, jamais l'élément touché (sinon le navigateur perd le geste) */
  const svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svgEl.style.display = 'block'; box.appendChild(svgEl);

  /* ---------- gestes : un seul système, sans défilement natif ----------
     Le navigateur ne fait rien dans cet onglet (touch-action:none, défilement désactivé) : c'est ce code qui
     fait défiler (un doigt), règle l'échelle (deux doigts) et reconnaît un toucher (doigt posé puis levé sans bouger).
     Ainsi aucun geste natif ne peut « voler » le suivant. Le doigt restant après un pincement continue en défilement. */
  let offY = 0, pinched = false;
  const G = { mode: null, y0: 0, x0: 0, off0: 0, pan0: 0, d0: 1, px0: PX, sec: 0, scr: 0, tapX: 0, tapY: 0, t0: 0, moved: false, axis: null };
  let secPerPx = 1; /* glisser à l'horizontale : la courbe suit le doigt (1 px = la durée affichée ÷ la largeur des courbes) */
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;
  const midY = t => (t[0].clientY + t[1].clientY) / 2 - box.getBoundingClientRect().top;
  const redraw = () => { if (last) draw({ ...last, dt: 0 }); };
  const setPX = (v, scr) => { const sec = (scr + offY - Y0) / PX, neg = (Y0 - TOP - 36) / PX; PX = Math.max(PMIN, Math.min(PMAX, v)); Y0 = TOP + 36 + neg * PX; offY = Y0 + sec * PX - scr; redraw(); };
  const begin = t => {
    if (t.length >= 2) { G.mode = 'pinch'; G.d0 = dist(t); G.px0 = PX; G.scr = midY(t); }
    else if (t.length === 1 && slider && t[0].clientY - box.getBoundingClientRect().top < 40) { G.mode = 'slider'; pickSpan(t[0].clientX - box.getBoundingClientRect().left); }
    else if (t.length === 1) { G.mode = 'pan'; G.y0 = t[0].clientY; G.x0 = t[0].clientX; G.off0 = offY; G.pan0 = panT; G.axis = null; }
    else G.mode = null; };
  box.addEventListener('touchstart', e => { e.preventDefault();
    if (e.touches.length === 1) { G.tapX = e.touches[0].clientX; G.tapY = e.touches[0].clientY; G.t0 = Date.now(); G.moved = false; }
    else G.moved = true; begin(e.touches); }, { passive: false });
  box.addEventListener('touchmove', e => { e.preventDefault(); if (!G.mode) return;
    if (G.mode === 'pinch' && e.touches.length >= 2) { pinched = true; setPX(G.px0 * dist(e.touches) / G.d0, G.scr); }
    else if (G.mode === 'slider' && e.touches.length === 1) { G.moved = true; pickSpan(e.touches[0].clientX - box.getBoundingClientRect().left); }
    else if (G.mode === 'pan' && e.touches.length === 1) { const dx = e.touches[0].clientX - G.x0, dy = e.touches[0].clientY - G.y0;
      /* le sens se décide au premier mouvement net : vertical = défiler les pilotes, horizontal = faire défiler le passé des courbes
         (vers la droite = plus ancien ; le moment de la course ne change pas) */
      if (!G.axis && Math.hypot(dx, dy) > 8) { G.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'; G.moved = true; }
      if (G.axis === 'x') { panT = Math.max(0, Math.min(maxPan, G.pan0 + dx * secPerPx));
        if (dx > 30) peek = true; else if (dx < -30 && panT <= 1) peek = false; /* plein écran même si rien de plus ancien à montrer */
        redraw(); }
      else if (G.axis === 'y') { offY = G.off0 - dy; redraw(); } } }, { passive: false });
  const end = e => { e.preventDefault(); if (e.touches.length === 0) G.axis = null;
    if (G.mode === 'pinch') store.set('ecarts-px', PX.toFixed(2));
    if (!e.touches.length && !G.moved && Date.now() - G.t0 < 500) tap(G.tapX, G.tapY);
    begin(e.touches); /* 2 → 1 doigt : on continue en défilement depuis ici */ };
  box.addEventListener('touchend', end, { passive: false }); box.addEventListener('touchcancel', end, { passive: false });
  /* Safari : bloquer le zoom de la page entière */
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(t => box.addEventListener(t, e => e.preventDefault(), { passive: false }));
  /* souris / ordinateur : molette = défiler, clic = toucher */
  box.addEventListener('wheel', e => { e.preventDefault(); if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { panT = Math.max(0, Math.min(maxPan, panT - e.deltaX * secPerPx)); peek = e.deltaX < 0 || panT > 1; } else offY += e.deltaY; redraw(); }, { passive: false });
  box.addEventListener('click', e => { if (e.pointerType === 'touch' || pinched) return; tap(e.clientX, e.clientY); });
  function tap(cx, cy) { const r = svgEl.getBoundingClientRect(), x = cx - r.left, y = cy - r.top;
    if (y - offY < 40) { pickSpan(x); return; }
    const z = hits.zoom.find(b => Math.hypot(b.x - x, b.y - y) < 20);
    if (z) { setPX(PX * (z.sign === '+' ? 1.5 : 1 / 1.5), box.clientHeight / 2); store.set('ecarts-px', PX.toFixed(2)); return; }
    const c = fold > .5 ? null : hits.cards.find(b => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1); if (c) onPick && onPick(c.n); }

  /* ---------- historique : écart avec le leader actuel ----------
     La courbe est coupée pendant chaque arrêt du pilote (et pendant ceux du leader de référence, qui décalent tout le monde) :
     pas de trait vertical, mais un point jaune « stand » au début de l'arrêt et à la reprise de la courbe normale.
     Les bornes de chaque arrêt sont ajoutées aux instants échantillonnés : même avec un grand pas (vue « Course »), aucun arrêt n'est sauté. */
  /* ---------- voiture fantôme : référence stable des courbes ----------
     Elle tourne au rythme du moment de la tête de course (voir « pace » : médiane des 3 tours précédents) ; P = repli.
     Pendant une VSC, une voiture de sécurité ou un drapeau rouge, elle ralentit comme le leader : le tour neutralisé lui prend
     le temps réel du premier passage. Une neutralisation ne fait donc plus descendre tout le monde ; un arrêt au stand, si.
     Son temps de passage à chaque ligne (tour l, secteur k) : G = B[l−1] + F[k] × durée du tour l, B = fins de tour cumulées
     depuis A = fin du tour 1 du leader, F = part moyenne des secteurs.
     Le leader de la course passe chaque ligne en premier : son retard sur le fantôme y vaut C − G (C = premier passage, toutes voitures).
     Écart d'un pilote au fantôme = son écart au leader + ce retard (interpolé entre deux lignes). Un dépassement ne change donc rien. */
  let gh = { key: '', pts: [], CR: {} };
  function ghost(R, T) {
    const C = [], CR = {}; /* C[l] = [s1, s2, fin] premiers passages ; CR[n] = passages du pilote n : [t, tour, secteur] */
    for (const d of R.D) { const L = R.L[d.n] || [], cr = CR[d.n] = [];
      for (let l = 1; l < L.length; l++) { const a = L[l]; if (!a || a.st == null) continue; let t = a.st;
        for (let k = 0; k < 3; k++) { if (!Number.isFinite(a.s[k])) break; t += a.s[k]; if (t > T) break; cr.push([t, l, k]); ((C[l] ??= [Infinity, Infinity, Infinity])[k] > t) && (C[l][k] = t); } } }
    let done = 0; for (let l = 1; l < C.length; l++) if (C[l] && Number.isFinite(C[l][2])) done = l;
    const nx = Object.values(CR).reduce((m, v) => m + v.length, 0), key = done + ':' + nx; if (key === gh.key) return gh;
    const D = [], f1 = [], f2 = [], DL = [], NL = []; /* DL[l] = durée réelle du tour l en tête ; NL[l] = tour neutralisé */
    for (let l = 2; l <= done; l++) if (C[l - 1] && Number.isFinite(C[l - 1][2]) && C[l]) { const a = C[l - 1][2], b = C[l][2], d = b - a; DL[l] = d;
      NL[l] = (R.NEU || []).some(z => z.a < b && (z.b ?? Infinity) > a); if (NL[l]) continue; D.push(d);
      if (Number.isFinite(C[l][0])) f1.push((C[l][0] - C[l - 1][2]) / d); if (Number.isFinite(C[l][1])) f2.push((C[l][1] - C[l - 1][2]) / d); }
    const med = v => { const w = v.slice().sort((x, y) => x - y); return w.length ? w[w.length >> 1] : null; };
    const P = med(D) || R.MED?.[2] || 90, F = [med(f1) ?? .33, med(f2) ?? .66, 1], A = C[1] && Number.isFinite(C[1][2]) ? C[1][2] : null, pts = [];
    /* rythme du moment : pour chaque tour bouclé, médiane des tours propres (ni arrêt, ni neutralisation) des 5 premiers à passer la ligne ;
       le fantôme du tour l prend la médiane des 3 tours précédents. Seuls des tours déjà finis servent : le passé n'est pas redessiné. */
    const M = [];
    for (let j = 2; j <= done; j++) { const fin = [];
      for (const d of R.D) { const a = R.L[d.n]?.[j]; if (a && a.st != null && Number.isFinite(a.dur) && a.st + a.dur <= T) fin.push([a.st + a.dur, d.n, a.dur]); }
      fin.sort((u, v) => u[0] - v[0]);
      M[j] = med(fin.slice(0, 5).filter(([, n]) => !R.isPitLap(n, j) && !R.lapNeutral(n, j)).map(f => f[2])); }
    const pace = l => med([l - 3, l - 2, l - 1].map(j => M[j]).filter(v => v != null)) ?? P;
    const dur = l => NL[l] && DL[l] ? DL[l] : pace(l), B = [A - P, A]; for (let l = 2; l < C.length + 2; l++) B[l] = B[l - 1] + dur(l);
    /* tour neutralisé : le fantôme passe chaque ligne exactement comme le premier de la course (même retard qu'au début du tour) */
    const G = A == null ? null : (l, k) => l < 1 ? A : NL[l] && DL[l] && C[l] && Number.isFinite(C[l][k]) ? C[l][k] - (C[l - 1][2] - B[l - 1]) : B[l - 1] + F[k] * dur(l);
    if (A != null) for (let l = 1; l < C.length; l++) if (C[l]) for (let k = 0; k < 3; k++) if (Number.isFinite(C[l][k])) pts.push([C[l][k], C[l][k] - G(l, k)]);
    pts.sort((u, v) => u[0] - v[0]); gh = { key, pts, P, CR, G }; return gh; }
  /* retard du leader sur le fantôme à l'instant t (interpolé ; avant/après : valeur la plus proche) */
  const offAt = t => { const p = gh.pts; if (!p.length) return 0; if (t <= p[0][0]) return p[0][1]; if (t >= p[p.length - 1][0]) return p[p.length - 1][1];
    let lo = 0, hi = p.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m][0] <= t) lo = m; else hi = m; }
    const f = (t - p[lo][0]) / (p[hi][0] - p[lo][0] || 1); return p[lo][1] + (p[hi][1] - p[lo][1]) * f; };

  let pdots = {};
  /* Courbe d'un pilote = son retard sur le fantôme à chaque ligne de chronométrage (fin de secteur, temps officiels),
     reliées en ligne droite : aucun calcul d'écart OpenF1 (ceux-ci s'emmêlent quand le leader s'arrête).
     Pendant un arrêt : coupure entre le dernier passage avant l'entrée des stands et le premier après la sortie ;
     un point jaune à chacun de ces deux passages. */
  function history(R, s, t0, t1) {
    const out = {}, step = Math.max(3, (t1 - t0) / 160); pdots = {}; if (!gh.G) return out;
    for (const r of s.rows) { const cr = (gh.CR[r.n] || []).map(([t, l, k]) => [t, t - gh.G(l, k)]), a = [], dots = [];
      if (!cr.length) { out[r.n] = a; continue; }
      const wins = (R.PIT[r.n] || []).map(p => { let i = cr.length - 1; while (i > 0 && cr[i][0] > p.inn) i--; let j = 0; while (j < cr.length - 1 && cr[j][0] < p.out) j++;
        return cr[i][0] <= p.inn && cr[j][0] >= p.out ? { a: cr[i], b: cr[j] } : null; }).filter(Boolean);
      const inPit = t => wins.some(w => t > w.a[0] && t < w.b[0]);
      const val = t => { if (t < cr[0][0] || t > cr[cr.length - 1][0]) return null; let lo = 0, hi = cr.length - 1;
        while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cr[m][0] <= t) lo = m; else hi = m; }
        const f = (t - cr[lo][0]) / (cr[hi][0] - cr[lo][0] || 1); return [t, cr[lo][1] + (cr[hi][1] - cr[lo][1]) * f]; };
      const ts = []; for (let t = Math.max(0, t0); t <= t1 + .01; t += step) ts.push(t);
      cr.forEach(c => { if (c[0] >= t0 && c[0] <= t1) ts.push(c[0]); }); wins.forEach(w => ts.push((w.a[0] + w.b[0]) / 2));
      ts.sort((u, v) => u - v);
      for (const t of ts) { if (t < t0 - .01 || t > t1 + .01) continue;
        if (inPit(t)) { if (a.length && a[a.length - 1]) a.push(null); continue; } a.push(val(t)); }
      wins.forEach(w => [w.a, w.b].forEach(p => { if (p[0] >= t0 && p[0] <= t1) dots.push(p); }));
      out[r.n] = a; pdots[r.n] = dots; }
    return out;
  }

  /* graduation lisible selon le zoom */
  const stepFor = px => [1, 2, 5, 10, 20, 30, 60].find(s => s * px >= 34) || 60;

  function draw(args) {
    last = args; const { R, s, T, dt, sel, slowTick } = args;
    const W = box.clientWidth; if (!W) return;
    let rows = s.rows.filter(r => r.gapNum != null && !hidden.has(r.d.code));
    if (!rows.length) rows = s.rows.filter(r => r.gapNum != null); if (!rows.length) return; /* tout masqué : on montre tout plutôt qu'un écran vide */
    /* repli animé des cartes (≈ 0,2 s) */
    const now = performance.now(), want = peek || panT > 1 ? 1 : 0, kf = Math.min(1, (now - foldAt) / 1000 * 10); foldAt = now;
    fold = Math.abs(want - fold) < .01 ? want : fold + (want - fold) * kf;
    if (fold !== want && !foldRaf) foldRaf = requestAnimationFrame(() => { foldRaf = 0; redraw(); });
    const AX0 = Math.round(W * .36), AX = Math.round(AX0 + (W - 46 - AX0) * fold), CX = AX0 + 22 + fold * W, CW = W - AX0 - 34;
    /* fenêtre affichée : [t1 − WIN, t1], t1 = maintenant − décalage */
    const lapT = R.MED[Math.max(2, Math.min(R.N, s.lap))] || 90, sp = SPANS.find(v => v.id === span) || SPANS[1];
    WIN = sp.laps ? sp.laps * lapT : Math.max(60, T); maxPan = Math.max(0, T - WIN); panT = Math.min(panT, maxPan);
    const t1 = T - panT, t0 = t1 - WIN; ghost(R, T); const key = span + ':' + Math.round(t0) + ':' + gh.key, offNow = offAt(T);
    if (key !== histKey || slowTick) { hist = history(R, s, t0, t1); histKey = key; }
    /* au-dessus du leader : autant de place que l'écart le plus négatif de l'historique affiché ; l'écran ne saute pas quand ça change */
    let gmin = 0; for (const r of rows) { if (r.gapNum + offNow < gmin) gmin = r.gapNum + offNow; for (const p of hist[r.n] || []) if (p && p[1] < gmin) gmin = p[1]; }
    const nY0 = TOP + 36 + Math.max(0, -gmin) * PX; offY += nY0 - Y0; Y0 = nY0;
    const y = g => Y0 + g * PX, x = t => 8 + (t - t0) / WIN * (AX - 16); secPerPx = WIN / (AX - 16);
    /* points à leur vrai écart (lissés) */
    const k = dt ? Math.min(1, dt * 6) : 1;
    rows.forEach(r => { const t = y(r.gapNum + offNow); SM[r.n] = SM[r.n] == null || !dt ? t : SM[r.n] + (t - SM[r.n]) * k; });
    /* cartes : centrées sur leur point si possible ; trop serrées, écartées le moins possible (régression isotone) */
    const S = CARD_H + GAP, blocks = [];
    rows.map((r, i) => SM[r.n] - i * S).forEach((v, i) => { blocks.push({ sum: v, n: 1, from: i });
      while (blocks.length > 1) { const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2]; if (a.sum / a.n <= b.sum / b.n) break; a.sum += b.sum; a.n += b.n; blocks.pop(); } });
    const CY = []; blocks.forEach(b => { for (let j = 0; j < b.n; j++) CY[b.from + j] = b.sum / b.n + (b.from + j) * S; });
    const lift = Math.max(0, TOP + CARD_H / 2 + 4 - CY[0]); for (let i = 0; i < CY.length; i++) CY[i] += lift;
    if (firstDraw) { offY = Math.max(0, Math.min(SM[rows[0].n], CY[0] - CARD_H / 2) - TOP - 8); firstDraw = false; } /* au départ : le leader et sa carte juste sous le bandeau */
    const H = Math.max(box.clientHeight, Math.max(SM[rows[rows.length - 1].n], CY[CY.length - 1]) + CARD_H);
    let o = '', hd = ''; /* hd = bandeau fixe en haut (choix de durée, numéros de tours) : ne défile pas */
    const st = stepFor(PX);
    /* graduation calée sur le leader à l'instant affiché : « +5 s » = 5 s derrière lui maintenant (les courbes, elles, ne bougent pas) */
    const g0 = offNow - Math.floor((offNow * PX + Y0 - TOP) / PX / st) * st;
    for (let g = g0; y(g) < H; g += st) o += `<line x1="0" y1="${y(g)}" x2="${AX}" y2="${y(g)}" stroke="#eef0f2" stroke-width="1"/>`;
    /* repères : fin de chaque tour du leader dans la fenêtre (un tour sur n pour rester lisible) */
    { const Ln = s.rows[0].n, laps = []; for (let l = 1; l < (R.L[Ln]?.length || 0); l++) { const e = R.L[Ln][l]?.end; if (e != null && e >= t0 && e <= t1) laps.push([l, e]); }
      const every = [1, 2, 5, 10, 20].find(v => laps.length / v * 34 <= AX - 16) || 20; laps.forEach(([l, e]) => { if (l % every) return; const xx = x(e);
        o += `<line x1="${xx}" y1="0" x2="${xx}" y2="${H}" stroke="#eef0f2" stroke-width="1"/>`; hd += `<text x="${xx}" y="54" text-anchor="middle" font-family="Inter,sans-serif" font-size="10.5" fill="#9aa1aa">T${l}</text>`; }); }
    /* curseur de durée : intitulé à gauche, crans à droite */
    { const x0 = 124, x1 = W - 26, step = (x1 - x0) / (SPANS.length - 1), ci = SPANS.indexOf(sp); slider = { x0, step };
      hd += `<text x="12" y="17" font-family="Inter,sans-serif" font-size="13" font-weight="700" fill="#111418">${sp.label}</text>`;
      hd += `<text x="12" y="33" font-family="Inter,sans-serif" font-size="11" font-weight="600" fill="${panT > 1 ? '#2f7cf6' : '#9aa1aa'}">${panT > 1 ? 'il y a ' + F1.clock(panT) : 'jusqu\'ici'}</text>`;
      hd += `<line x1="${x0}" y1="14" x2="${x1}" y2="14" stroke="#e6e8eb" stroke-width="4" stroke-linecap="round"/><line x1="${x0}" y1="14" x2="${x0 + ci * step}" y2="14" stroke="#111418" stroke-width="4" stroke-linecap="round"/>`;
      SPANS.forEach((v, i) => { const xx = x0 + i * step;
        hd += `<circle cx="${xx}" cy="14" r="3" fill="${i <= ci ? '#111418' : '#c9cdd2'}"/><text x="${xx}" y="33" text-anchor="middle" font-family="Inter,sans-serif" font-size="10.5" font-weight="${i === ci ? 700 : 500}" fill="${i === ci ? '#111418' : '#9aa1aa'}">${v.short}</text>`; });
      hd += `<circle cx="${x0 + ci * step}" cy="14" r="9" fill="#fff" stroke="#111418" stroke-width="2.5"/>`; }
    /* trait « maintenant » */
    o += `<line x1="${AX}" y1="0" x2="${AX}" y2="${H - 6}" stroke="#111418" stroke-width="2.5" stroke-linecap="round"/>`;
    /* vrais historiques, sur la même échelle (épaisseur réglée sur le groupe) */
    o += '<g fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">';
    rows.slice().reverse().forEach(r => { let d = '', pen = false;
      (hist[r.n] || []).forEach(p => { if (!p) { pen = false; return; } const yy = y(p[1]); d += (pen ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + yy.toFixed(1); pen = true; });
      if (pen && panT < 1) d += 'L' + AX + ' ' + SM[r.n].toFixed(1); /* relié au point seulement si la fenêtre finit maintenant */
      o += `<path d="${d}" stroke="${r.d.col}"${sel != null && r.n !== sel ? ' opacity=".2"' : ''}${r.d.second ? ' stroke-dasharray="5 3"' : ''}/>`; });
    o += '</g>';
    /* points « stand » : début de l'arrêt et reprise de la courbe */
    rows.forEach(r => (pdots[r.n] || []).forEach(p => { o += `<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="4.5" fill="#f2c230" stroke="#111418" stroke-width="1.5"${sel != null && r.n !== sel ? ' opacity=".25"' : ''}/>`; }));
    /* plein écran : le nom de chaque pilote au bout de sa courbe (écartés pour rester lisibles) */
    if (fold > .05) { const ends = []; rows.forEach(r => { const a = hist[r.n] || []; for (let i = a.length - 1; i >= 0; i--) if (a[i]) { ends.push({ r, y: y(a[i][1]) }); break; } });
      ends.sort((a, b) => a.y - b.y); let prev = -1e9; ends.forEach(e => { e.ly = Math.max(e.y, prev + 12); prev = e.ly; });
      o += `<g opacity="${fold.toFixed(2)}">` + ends.map(e => `<text x="${AX + 6}" y="${(e.ly + 4).toFixed(1)}" font-family="Inter,sans-serif" font-size="11" font-weight="700" fill="${e.r.d.col}" stroke="#fff" stroke-width="3" paint-order="stroke"${sel != null && e.r.n !== sel ? ' opacity=".3"' : ''}>${esc(e.r.d.code)}</text>`).join('') + '</g>'; }
    /* valeurs de l'échelle, par-dessus les courbes */
    for (let g = g0; y(g) < H; g += st) o += `<text x="${AX - 8}" y="${y(g) - 4}" text-anchor="end" font-family="Inter,sans-serif" font-size="10.5" font-weight="600" fill="#8a919b" stroke="#fff" stroke-width="3" paint-order="stroke">${(v => v > 0 ? '+' + v + ' s' : v < 0 ? '−' + (-v) + ' s' : 'leader')(Math.round(g - offNow))}</text>`;
    /* points : la voiture de devant par-dessus (effacés en plein écran) */
    if (fold < .95) o += `<g opacity="${(1 - fold).toFixed(2)}">`;
    if (fold < .95) rows.slice().reverse().forEach(r => { const yy = SM[r.n], c = r.d.col;
      o += r.d.second ? `<circle cx="${AX}" cy="${yy}" r="11" fill="#fff" stroke="${c}" stroke-width="4"/>` : `<circle cx="${AX}" cy="${yy}" r="12" fill="${c}" stroke="#fff" stroke-width="2"/>`;
      o += `<text x="${AX}" y="${yy + 4.5}" text-anchor="middle" font-family="Inter,sans-serif" font-size="12" font-weight="700" fill="${r.d.second ? '#111418' : '#fff'}">${r.pos}</text>`;
      if (r.n === sel) o += `<circle cx="${AX}" cy="${yy}" r="16" fill="none" stroke="#2f7cf6" stroke-width="2"/>`; });
    if (fold < .95) o += '</g>';
    /* cartes */
    const fin = R.E.some(e => e.kind === 'end' && e.at <= T);
    if (fold < .95) rows.forEach((r, i) => { const cy = CY[i], top = cy - CARD_H / 2, c = r.d.col, h = CARD_H;
      if (Math.abs(cy - SM[r.n]) > 4 && fold < .05) o += `<path d="M${AX + 13} ${SM[r.n].toFixed(1)} L${CX - 4} ${cy.toFixed(1)}" stroke="#9aa1aa" stroke-width="1.2" fill="none"/>`;
      /* ligne 1 : écart avec la voiture devant + ce qu'il lui reprend ou perd (aux lignes de secteur, seulement si net) */
      const sure = r.trend != null && r.trendSure, up = sure && r.trend < -0.1, dn = sure && r.trend > 0.1;
      const l1 = r.inPit ? ['au stand', '#2f7cf6'] : r.afterNote ? [`pén. ${r.trackPos}e→${r.pos}e`, '#d81f26'] : r.pos === 1 ? ['leader', '#6a7280']
        : r.iv != null ? [`+${fr(r.iv)} s` + (up ? ` · reprend ${fr(-r.trend)}` : dn ? ` · perd ${fr(r.trend)}` : ''), up ? '#0f9d58' : dn ? '#d81f26' : '#111418'] : ['', '#111418'];
      /* ligne 3 : rythme face au prévu de son relais, avec la cause probable */
      const SW = { 'plus rapide': '#0f9d58', 'au rythme': '#6a7280', 'plus lent': '#d81f26' };
      const l3 = s.neu ? ['neutralisé', '#9aa1aa'] : fin || r.inPit ? ['', '#9aa1aa'] : !r.self ? ['rythme : en attente', '#9aa1aa']
        : [r.self.word === 'au rythme' ? 'au rythme prévu' : `${r.self.word} ${r.self.v > 0 ? '+' : '−'}${fr(Math.abs(r.self.v))}${r.self.cause ? ' · ' + r.self.cause : ' s/t'}`, SW[r.self.word]];
      const CODE = 70, tx = CX + CODE + 14, rh = h / 3;
      o += `<g data-n="${r.n}" style="cursor:pointer"${sel != null && r.n !== sel ? ' opacity=".45"' : ''}>`;
      o += `<rect x="${CX}" y="${top}" width="${CW}" height="${h}" rx="9" fill="#fff" stroke="${r.n === sel ? '#2f7cf6' : '#dfe2e6'}" stroke-width="${r.n === sel ? 2 : 1.2}"/>`;
      o += `<rect x="${CX}" y="${top}" width="5" height="${h}" rx="2.5" fill="${c}"/>`;
      o += `<text x="${CX + 14}" y="${top + 36}" font-family="${COND}" font-size="30" font-weight="700" fill="${r.inPit ? '#2f7cf6' : '#111418'}">${esc(r.d.code)}</text>`;
      o += `<line x1="${CX + CODE + 6}" y1="${top + 6}" x2="${CX + CODE + 6}" y2="${top + h - 6}" stroke="#e6e8eb" stroke-width="1"/>`;
      /* basique : écart au leader et intervalle avec la voiture devant */
      const right = CX + CW - 12, row = (y, label, val, col) => `<text x="${tx}" y="${y}" font-family="Inter,sans-serif" font-size="11.5" font-weight="500" fill="#8a919b">${label}</text>`
        + `<text x="${right}" y="${y}" text-anchor="end" font-family="Inter,sans-serif" font-size="16" font-weight="700" fill="${col}">${esc(val)}</text>`;
      if (r.inPit) o += row(top + h / 2 + 5, '', 'au stand', '#2f7cf6');
      else if (r.pos === 1) o += row(top + h / 2 + 5, '', 'leader', '#111418');
      else { o += row(top + rh * 1.1 + 4, 'leader', r.gapNum != null ? `+${fr(r.gapNum)} s` : '—', '#111418');
        o += row(top + rh * 2.25 + 4, 'devant', r.iv != null ? `+${fr(r.iv)} s` : '—', '#111418'); }
      o += '</g>'; });
    offY = Math.max(0, Math.min(offY, H - box.clientHeight)); svgEl.style.transform = `translateY(${-offY}px)`;
    o += `<g transform="translate(0 ${offY.toFixed(1)})"><rect x="0" y="0" width="${W}" height="62" fill="#fff"/><line x1="0" y1="62" x2="${W}" y2="62" stroke="#e6e8eb"/>${hd}</g>`;
    svgEl.setAttribute('width', W); svgEl.setAttribute('height', H); svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`); svgEl.innerHTML = o;
    hits = { cards: rows.map((r, i) => ({ n: r.n, x0: CX, x1: CX + CW, y0: CY[i] - CARD_H / 2, y1: CY[i] + CARD_H / 2 })), zoom: [] };
  }
  /* panneau « Pilotes affichés » : liste à cocher dans l'ordre de course, raccourcis Top 3 / 5 / 10 / Tous */
  function openPicker(sheet) {
    if (!last) return; const rows = last.s.rows, grid = sheet.querySelector('.pk-grid');
    const paint = () => { grid.innerHTML = rows.map((r, i) => `<button data-c="${esc(r.d.code)}" aria-pressed="${!hidden.has(r.d.code)}" style="--c:${r.d.col}"><i>${i + 1}</i>${esc(r.d.code)}</button>`).join('');
      sheet.querySelector('.pk-n').textContent = `${rows.filter(r => !hidden.has(r.d.code)).length} / ${rows.length}`; };
    grid.onclick = e => { const b = e.target.closest('button'); if (!b) return; const h = new Set(hidden), c = b.dataset.c;
      if (h.has(c)) h.delete(c); else if (rows.filter(r => !h.has(r.d.code)).length > 1) h.add(c); /* au moins un pilote reste */
      setHidden(h); paint(); };
    sheet.querySelectorAll('[data-top]').forEach(b => b.onclick = () => { const k = +b.dataset.top || rows.length;
      setHidden(rows.slice(k).map(r => r.d.code)); paint(); });
    paint(); sheet.hidden = false; }
  return { draw, openPicker, hiddenCount: () => hidden.size, state: () => ({ PX, offY }) };
}
