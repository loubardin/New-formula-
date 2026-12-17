/* Carte du circuit : voitures à leur position GPS, à chaque image.
   - Orientation fixe par circuit (la plus grande à l'écran pour un cadre 3:2), choisie une fois.
   - Peloton serré : les points se décalent le long du tracé pour ne pas se couvrir ; le décalage est lissé dans le temps.
   - Toucher un pilote : zoom animé sur lui et ses voisins, fantôme « s'il s'arrête maintenant ». Toucher le vide : vue entière.
   - Noms jamais superposés, reliés à leur point s'ils en sont éloignés. La voiture de devant est dessinée par-dessus. */
import F1 from './engine.js';

export function MapView(canvas, { onPick } = {}) {
  const g = canvas.getContext('2d');
  let geo = null, view = { k: 1, x: 0, y: 0 }, target = null, lastCars = [], W = 0, H = 0, dpr = 1;
  const SM = {}; /* décalage le long du tracé, lissé : n → ds (en fraction de tour) */

  /* ---------- géométrie du tracé ---------- */
  function setTrack(outline, key) {
    const pts = outline.slice(); if (pts.length < 50) { geo = null; return; }
    /* orientation : meilleure échelle dans un cadre 3:2, gardée pour ce circuit */
    let rot = null; try { rot = JSON.parse(localStorage.getItem('rot:' + key)); } catch (e) {}
    if (rot == null) { let best = -1; for (let d = 0; d < 180; d += 2) { const a = d * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
        let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; pts.forEach(([x, y]) => { const u = x * c - y * s, v = -(x * s + y * c); x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); });
        const k = Math.min(3 / (x1 - x0), 2 / (y1 - y0)); if (k > best) { best = k; rot = d; } }
      try { localStorage.setItem('rot:' + key, JSON.stringify(rot)); } catch (e) {} }
    const a = rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const P = pts.map(([x, y]) => [x * c - y * s, -(x * s + y * c)]);
    const cum = [0]; for (let i = 1; i < P.length; i++) cum[i] = cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
    const close = Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]), L = cum[cum.length - 1] + close;
    geo = { c, s, P, cum, L, key }; fit();
  }
  function fit() { if (!geo) return; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; geo.P.forEach(([x, y]) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); });
    const pad = 26, k = Math.min((W - 2 * pad) / (x1 - x0), (H - 2 * pad) / (y1 - y0)); geo.base = { k, ox: (W - (x1 - x0) * k) / 2 - x0 * k, oy: (H - (y1 - y0) * k) / 2 - y0 * k }; }
  const rotXY = ([x, y]) => [x * geo.c - y * geo.s, -(x * geo.s + y * geo.c)];
  const toBase = ([u, v]) => [u * geo.base.k + geo.base.ox, v * geo.base.k + geo.base.oy];
  const toScr = ([x, y]) => [x * view.k + view.x, y * view.k + view.y];
  /* fraction de tour → point (repère tourné) */
  function along(f) { f = ((f % 1) + 1) % 1; const d = f * geo.L, cum = geo.cum, P = geo.P; let lo = 0, hi = cum.length - 1;
    if (d >= cum[hi]) { const u = (d - cum[hi]) / (geo.L - cum[hi] || 1); return [P[hi][0] + (P[0][0] - P[hi][0]) * u, P[hi][1] + (P[0][1] - P[hi][1]) * u]; }
    while (lo < hi - 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
    const u = (d - cum[lo]) / (cum[hi] - cum[lo] || 1); return [P[lo][0] + (P[hi][0] - P[lo][0]) * u, P[lo][1] + (P[hi][1] - P[lo][1]) * u]; }
  /* point (repère tourné) → fraction de tour et distance au tracé */
  function project([x, y]) { const P = geo.P; let bd = 1e18, bf = 0;
    for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
      let u = ((x - a[0]) * dx + (y - a[1]) * dy) / l2; u = u < 0 ? 0 : u > 1 ? 1 : u; const qx = a[0] + u * dx - x, qy = a[1] + u * dy - y, d = qx * qx + qy * qy;
      if (d < bd) { bd = d; bf = ((geo.cum[i] ?? 0) + u * Math.sqrt(l2)) / geo.L; } }
    return { f: bf, dist: Math.sqrt(bd) }; }

  /* ---------- dessin ---------- */
  function resize() { const r = canvas.getBoundingClientRect(); dpr = devicePixelRatio || 1; W = r.width; H = r.height; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); fit(); }

  /* le cadre de la carte peut changer de taille après le premier dessin (liste remplie, rotation) :
     on recale le canvas à chaque fois, sinon le navigateur étire l'image et le tracé se déforme */
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => resize()).observe(canvas);
  function draw({ R, s, T, dt, gps, sel }) {
    { const r = canvas.getBoundingClientRect(); if (!W || Math.abs(r.width - W) > .5 || Math.abs(r.height - H) > .5) resize(); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    if (!geo) { g.fillStyle = '#6a7280'; g.font = '500 13px Inter,sans-serif'; g.textAlign = 'center'; g.fillText(gps.ready() ? 'Positions GPS indisponibles' : 'Chargement du tracé…', W / 2, H / 2); lastCars = []; return; }
    /* voitures : position GPS → repère de base */
    const cars = [];
    s.rows.forEach(r => { const p = gps.at(r.n, T); if (!p) return; const rp = rotXY(p), pr = project(rp); cars.push({ r, rp, f: pr.f, off: pr.dist * geo.base.k > 14 }); });
    /* zoom : pilote suivi et ses deux voisins de chaque côté */
    const selCar = sel != null ? cars.find(c => c.r.n === sel) : null;
    if (selCar) { const i = s.rows.indexOf(selCar.r), grp = s.rows.slice(Math.max(0, i - 2), i + 3).map(r => cars.find(c => c.r === r)).filter(Boolean);
      /* le cadre contient aussi le fantôme d'arrêt */
      const pts = grp.map(c => toBase(c.rp)); if (!selCar.r.inPit && selCar.r.rejoin) { const gp = gps.at(selCar.r.n, T - s.loss); if (gp) pts.push(toBase(rotXY(gp))); }
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; pts.forEach(([x, y]) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); });
      const k = Math.max(1, Math.min(3.2, Math.min((W - 120) / Math.max(1, x1 - x0), (H - 90) / Math.max(1, y1 - y0)))); target = { k, x: W / 2 - (x0 + x1) / 2 * k, y: H / 2 - (y0 + y1) / 2 * k }; }
    else target = { k: 1, x: 0, y: 0 };
    const a = dt ? Math.min(1, dt * 4) : 1; view = { k: view.k + (target.k - view.k) * a, x: view.x + (target.x - view.x) * a, y: view.y + (target.y - view.y) * a };
    /* tracé */
    g.lineJoin = g.lineCap = 'round'; g.beginPath(); geo.P.forEach((p, i) => { const [x, y] = toScr(toBase(p)); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath();
    g.strokeStyle = s.neu ? '#f2c230' : '#dfe2e6'; g.lineWidth = 9; g.stroke();
    { const [x0, y0] = toScr(toBase(geo.P[0])), [x1, y1] = toScr(toBase(geo.P[Math.min(6, geo.P.length - 1)])); g.save(); g.translate(x0, y0); g.rotate(Math.atan2(y1 - y0, x1 - x0));
      g.fillStyle = '#111'; g.fillRect(-2, -8, 4, 16); g.beginPath(); g.moveTo(10, -5); g.lineTo(18, 0); g.lineTo(10, 5); g.fill(); g.restore(); }
    /* écartement le long du tracé : distance mini entre deux points = 19 px à l'écran */
    const on = cars.filter(c => !c.off).sort((u, w) => u.f - w.f), minF = 19 / (geo.L * geo.base.k * view.k);
    const pos = on.map(c => c.f);
    for (let it = 0; it < 12; it++) { let moved = false; for (let i = 0; i < pos.length; i++) { const j = (i + 1) % pos.length; if (pos.length < 2) break;
        let d = pos[j] - pos[i]; if (j === 0) d += 1; if (d < minF) { const m = (minF - d) / 2; pos[i] -= m; pos[j] += m; moved = true; } } if (!moved) break; }
    on.forEach((c, i) => { const want = pos[i] - c.f, prev = SM[c.r.n]; const v = prev == null || !dt ? want : prev + (want - prev) * Math.min(1, dt * 5); SM[c.r.n] = v; c.xy = toScr(toBase(along(c.f + v))); });
    cars.forEach(c => { if (c.off) { c.xy = toScr(toBase(c.rp)); SM[c.r.n] = 0; } });
    /* duels sous la seconde, écart qui se réduit : trait vert */
    if (!s.neu) cars.forEach(c => { const r = c.r; if (!r.ahead || r.iv == null || r.iv > 1 || r.inPit || !(r.trend < -0.1)) return; const o = cars.find(x => x.r === r.ahead); if (!o) return;
      g.strokeStyle = '#0f9d58'; g.lineWidth = 4; g.beginPath(); g.moveTo(...c.xy); g.lineTo(...o.xy); g.stroke(); });
    /* fantôme : où était le pilote suivi il y a « coût d'un arrêt » secondes */
    let ghost = null; if (selCar && !selCar.r.inPit && selCar.r.rejoin) { const p = gps.at(selCar.r.n, T - s.loss); if (p) { ghost = toScr(toBase(rotXY(p)));
      g.setLineDash([3, 3]); g.strokeStyle = '#2f7cf6'; g.lineWidth = 2; g.beginPath(); g.arc(ghost[0], ghost[1], 9, 0, 7); g.stroke(); g.setLineDash([]); } }
    /* points : la voiture de devant par-dessus */
    cars.slice().sort((u, w) => w.r.pos - u.r.pos).forEach(c => { const r = c.r, [x, y] = c.xy, col = r.d.col;
      g.globalAlpha = r.inPit ? .55 : 1; g.beginPath(); g.arc(x, y, 9, 0, 7);
      if (r.d.second) { g.fillStyle = '#fff'; g.fill(); g.lineWidth = 3; g.strokeStyle = col; g.stroke(); g.fillStyle = '#111'; } else { g.fillStyle = col; g.fill(); g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.stroke(); g.fillStyle = '#fff'; }
      if (r.n === sel) { g.lineWidth = 2; g.strokeStyle = '#2f7cf6'; g.beginPath(); g.arc(x, y, 12.5, 0, 7); g.stroke(); }
      g.font = '700 10px Inter,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(r.pos, x, y + .5); g.globalAlpha = 1; });
    /* noms */
    const boxes = cars.map(c => [c.xy[0] - 9, c.xy[1] - 9, c.xy[0] + 9, c.xy[1] + 9]); if (ghost) boxes.push([ghost[0] - 9, ghost[1] - 9, ghost[0] + 9, ghost[1] + 9]);
    const hit = b => b[0] < 2 || b[2] > W - 2 || b[1] < 2 || b[3] > H - 2 || boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
    const DIR = [[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]];
    const label = (x, y, txt, color, font) => { g.font = font; const w = g.measureText(txt).width + 6, h = 15;
      for (const dist of [13, 22, 32, 44]) for (const [dx, dy] of DIR) { const cx = x + dx * dist, cy = y + dy * (dist - 2);
        const b = dx > 0 ? [cx, cy - h / 2, cx + w, cy + h / 2] : dx < 0 ? [cx - w, cy - h / 2, cx, cy + h / 2] : [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
        if (hit(b)) continue; boxes.push(b);
        if (dist > 13) { g.strokeStyle = '#9aa1aa'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(Math.max(b[0], Math.min(b[2], x)), Math.max(b[1], Math.min(b[3], y))); g.stroke(); }
        g.fillStyle = 'rgba(255,255,255,.88)'; g.fillRect(b[0], b[1], w, h); g.fillStyle = color; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(txt, b[0] + 3, (b[1] + b[3]) / 2 + .5); return; } };
    const NAME = '700 13px "Barlow Condensed","Arial Narrow",Inter,sans-serif';
    cars.slice().sort((u, w) => (u.r.n === sel ? -1 : 0) - (w.r.n === sel ? -1 : 0) || u.r.pos - w.r.pos).forEach(c => label(c.xy[0], c.xy[1], c.r.d.code + (c.r.inPit ? ' · stand' : ''), c.r.inPit ? '#2f7cf6' : '#111', NAME));
    if (ghost) label(ghost[0], ghost[1], `${selCar.r.d.code} s'il s'arrête : ${F1.nthFr(selCar.r.rejoin)}${s.neu ? ' (VSC)' : ''}`, '#2f7cf6', '600 11.5px Inter,sans-serif');
    /* aucune voiture : le dire, avec la raison */
    if (!cars.length) { g.fillStyle = '#6a7280'; g.font = '500 13px Inter,sans-serif'; g.textAlign = 'center';
      g.fillText(gps.err ? 'Positions GPS indisponibles (' + gps.err + '), nouvel essai…' : 'Chargement des positions GPS…', W / 2, H - 14); }
    lastCars = cars;
  }

  /* toucher : le pilote le plus proche (moins de 24 px), sinon aucun */
  canvas.addEventListener('click', e => { const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bd = 24 * 24; lastCars.forEach(c => { const d = (c.xy[0] - x) ** 2 + (c.xy[1] - y) ** 2; if (d < bd) { bd = d; best = c.r.n; } }); onPick && onPick(best); });
  return { setTrack, resize, draw, hasTrack: () => !!geo, carsOnScreen: () => lastCars.map(c => ({ n: c.r.n, x: c.xy[0], y: c.xy[1] })) };
}
