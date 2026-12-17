/* Onglet Écarts (d'après le croquis) :
   - échelle LINÉAIRE et FIXE : 1 s = PX pixels partout, réglable en pinçant (deux doigts), retenue sur le téléphone ;
   - trait vertical = maintenant ; chaque voiture = un point à son écart réel avec le leader ;
   - à gauche, le vrai historique de chaque pilote sur la même échelle : à chaque instant passé, la courbe est à la hauteur
     de son écart d'alors avec le leader actuel (on lit « il était à 6 s il y a 2 minutes ») ;
   - à droite, une carte par pilote (écart devant / pneu / rythme), centrée sur son point si possible, sinon écartée et reliée.
   La vue défile verticalement ; les positions sont lissées dans le temps. */
import F1 from './engine.js';

const TYRE = { S: '#e8352b', M: '#f2c230', H: '#e9ecef', I: '#3fae49', W: '#2f7cf6', '?': '#999' };
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = (x, d = 1) => x.toFixed(d).replace('.', ',');
const COND = "'Barlow Condensed','Roboto Condensed','Arial Narrow','Liberation Sans Narrow',sans-serif";
const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };

export function GapsView(box, { onPick, onScrub } = {}) {
  const CARD_H = 52, GAP = 6, WIN = 180, TOP = 80, PMIN = 3, PMAX = 120;
  let PX = +store.get('ecarts-px') || 24; /* pixels par seconde */
  const SM = {}; let hist = {}, histT = -1, last = null, hits = { cards: [], zoom: [] };
  /* support de dessin permanent : seul son contenu change, jamais l'élément touché (sinon le navigateur perd le geste) */
  const svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svgEl.style.display = 'block'; box.appendChild(svgEl);

  /* ---------- gestes : un seul système, sans défilement natif ----------
     Le navigateur ne fait rien dans cet onglet (touch-action:none, défilement désactivé) : c'est ce code qui
     fait défiler (un doigt), règle l'échelle (deux doigts) et reconnaît un toucher (doigt posé puis levé sans bouger).
     Ainsi aucun geste natif ne peut « voler » le suivant. Le doigt restant après un pincement continue en défilement. */
  let offY = 0, pinched = false;
  const G = { mode: null, y0: 0, x0: 0, off0: 0, d0: 1, px0: PX, sec: 0, scr: 0, tapX: 0, tapY: 0, t0: 0, moved: false, axis: null };
  let secPerPx = 1; /* glisser à l'horizontale : 1 px = autant de secondes que l'historique tracé (la courbe suit le doigt) */
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;
  const midY = t => (t[0].clientY + t[1].clientY) / 2 - box.getBoundingClientRect().top;
  const redraw = () => { if (last) draw({ ...last, dt: 0 }); };
  const setPX = (v, scr) => { const sec = (scr + offY - TOP) / PX; PX = Math.max(PMIN, Math.min(PMAX, v)); offY = TOP + sec * PX - scr; redraw(); };
  const begin = t => {
    if (t.length >= 2) { G.mode = 'pinch'; G.d0 = dist(t); G.px0 = PX; G.scr = midY(t); }
    else if (t.length === 1) { G.mode = 'pan'; G.y0 = t[0].clientY; G.x0 = t[0].clientX; G.off0 = offY; G.axis = null; }
    else G.mode = null; };
  box.addEventListener('touchstart', e => { e.preventDefault();
    if (e.touches.length === 1) { G.tapX = e.touches[0].clientX; G.tapY = e.touches[0].clientY; G.t0 = Date.now(); G.moved = false; }
    else G.moved = true; begin(e.touches); }, { passive: false });
  box.addEventListener('touchmove', e => { e.preventDefault(); if (!G.mode) return;
    if (G.mode === 'pinch' && e.touches.length >= 2) { pinched = true; setPX(G.px0 * dist(e.touches) / G.d0, G.scr); }
    else if (G.mode === 'pan' && e.touches.length === 1) { const dx = e.touches[0].clientX - G.x0, dy = e.touches[0].clientY - G.y0;
      /* le sens se décide au premier mouvement net : vertical = défiler, horizontal = remonter le temps */
      if (!G.axis && Math.hypot(dx, dy) > 8) { G.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'; G.moved = true; if (G.axis === 'x') onScrub && onScrub('start'); }
      if (G.axis === 'x') onScrub && onScrub('move', -dx * secPerPx);
      else if (G.axis === 'y') { offY = G.off0 - dy; redraw(); } } }, { passive: false });
  const end = e => { e.preventDefault(); if (G.axis === 'x' && e.touches.length === 0) { onScrub && onScrub('end'); G.axis = null; }
    if (G.mode === 'pinch') store.set('ecarts-px', PX.toFixed(2));
    if (!e.touches.length && !G.moved && Date.now() - G.t0 < 500) tap(G.tapX, G.tapY);
    begin(e.touches); /* 2 → 1 doigt : on continue en défilement depuis ici */ };
  box.addEventListener('touchend', end, { passive: false }); box.addEventListener('touchcancel', end, { passive: false });
  /* Safari : bloquer le zoom de la page entière */
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(t => box.addEventListener(t, e => e.preventDefault(), { passive: false }));
  /* souris / ordinateur : molette = défiler, clic = toucher */
  box.addEventListener('wheel', e => { e.preventDefault(); offY += e.deltaY; redraw(); }, { passive: false });
  box.addEventListener('click', e => { if (e.pointerType === 'touch' || pinched) return; tap(e.clientX, e.clientY); });
  function tap(cx, cy) { const r = svgEl.getBoundingClientRect(), x = cx - r.left, y = cy - r.top;
    const z = hits.zoom.find(b => Math.hypot(b.x - x, b.y - y) < 20);
    if (z) { setPX(PX * (z.sign === '+' ? 1.5 : 1 / 1.5), box.clientHeight / 2); store.set('ecarts-px', PX.toFixed(2)); return; }
    const c = hits.cards.find(b => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1); if (c) onPick && onPick(c.n); }

  /* ---------- historique : écart avec le leader actuel, toutes les 3 s ; coupé pendant ses propres passages au stand ---------- */
  function history(R, s, T) {
    const L = s.rows[0]; if (!L) return {}; const out = {};
    for (const r of s.rows) { const pits = R.PIT[r.n] || [], a = [];
      for (let t = Math.max(0, T - WIN); t <= T + .01; t += 3) {
        if (pits.some(p => t >= p.inn && t <= p.out)) { a.push(null); continue; }
        const g = F1.gapAt(R, r.n, t), gl = F1.gapAt(R, L.n, t);
        a.push(typeof g === 'number' && typeof gl === 'number' ? [t, g - gl] : null); }
      out[r.n] = a; }
    return out;
  }

  /* graduation lisible selon le zoom */
  const stepFor = px => [1, 2, 5, 10, 20, 30, 60].find(s => s * px >= 34) || 60;

  function draw(args) {
    last = args; const { R, s, T, dt, sel, slowTick } = args;
    const W = box.clientWidth; if (!W) return;
    const rows = s.rows.filter(r => r.gapNum != null); if (!rows.length) return;
    if (slowTick || histT < 0 || Math.abs(T - histT) > 30) { hist = history(R, s, T); histT = T; }
    const AX = Math.round(W * .36), CX = AX + 22, CW = W - CX - 12;
    const y = g => TOP + g * PX, x = t => 8 + (t - (T - WIN)) / WIN * (AX - 16); secPerPx = WIN / (AX - 16);
    /* points à leur vrai écart (lissés) */
    const k = dt ? Math.min(1, dt * 6) : 1;
    rows.forEach(r => { const t = y(r.gapNum); SM[r.n] = SM[r.n] == null || !dt ? t : SM[r.n] + (t - SM[r.n]) * k; });
    /* cartes : centrées sur leur point si possible ; trop serrées, écartées le moins possible (régression isotone) */
    const S = CARD_H + GAP, blocks = [];
    rows.map((r, i) => SM[r.n] - i * S).forEach((v, i) => { blocks.push({ sum: v, n: 1, from: i });
      while (blocks.length > 1) { const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2]; if (a.sum / a.n <= b.sum / b.n) break; a.sum += b.sum; a.n += b.n; blocks.pop(); } });
    const CY = []; blocks.forEach(b => { for (let j = 0; j < b.n; j++) CY[b.from + j] = b.sum / b.n + (b.from + j) * S; });
    const lift = Math.max(0, TOP - CY[0]); for (let i = 0; i < CY.length; i++) CY[i] += lift;
    const H = Math.max(box.clientHeight, Math.max(SM[rows[rows.length - 1].n], CY[CY.length - 1]) + CARD_H);
    let o = '';
    const st = stepFor(PX);
    for (let g = 0; y(g) < H; g += st) o += `<line x1="0" y1="${y(g)}" x2="${AX}" y2="${y(g)}" stroke="#eef0f2" stroke-width="1"/>`;
    for (let m = 1; m < WIN / 60; m++) { const xx = x(T - m * 60); o += `<line x1="${xx}" y1="${TOP - 30}" x2="${xx}" y2="${H}" stroke="#eef0f2" stroke-width="1"/>`;
      o += `<text x="${xx}" y="${TOP - 34}" text-anchor="middle" font-family="Inter,sans-serif" font-size="10.5" fill="#9aa1aa">−${m} min</text>`; }
    /* trait « maintenant » et pastille */
    o += `<line x1="${AX}" y1="${TOP - 26}" x2="${AX}" y2="${H - 6}" stroke="#111418" stroke-width="2.5" stroke-linecap="round"/>`;
    const neu = s.neu, pill = `T${s.lap} · ${F1.clock(T)}`;
    o += `<rect x="${AX - 62}" y="8" width="124" height="30" rx="15" fill="${neu ? '#f2c230' : '#111418'}"/><text x="${AX}" y="28.5" text-anchor="middle" font-family="${COND}" font-size="18" font-weight="700" fill="${neu ? '#111418' : '#fff'}">${esc(neu ? neu.type + ' · ' + pill : pill)}</text>`;
    /* échelle : − 1 s = N px + */
    const zb = (cx, sign) => `<g data-zoom="${sign}" style="cursor:pointer"><circle cx="${cx}" cy="23" r="14" fill="#eef0f2"/><text x="${cx}" y="28.5" text-anchor="middle" font-family="Inter,sans-serif" font-size="17" font-weight="700" fill="#111418">${sign === '+' ? '+' : '−'}</text></g>`;
    o += zb(W - 112, '-') + `<text x="${W - 68}" y="27" text-anchor="middle" font-family="Inter,sans-serif" font-size="11.5" font-weight="600" fill="#6a7280">1 s = ${Math.round(PX)} px</text>` + zb(W - 26, '+');
    /* vrais historiques, sur la même échelle (épaisseur réglée sur le groupe) */
    o += '<g fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">';
    rows.slice().reverse().forEach(r => { let d = '', pen = false;
      (hist[r.n] || []).forEach(p => { if (!p) { pen = false; return; } const yy = Math.max(TOP - 24, y(p[1])); d += (pen ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + yy.toFixed(1); pen = true; });
      if (pen) d += 'L' + AX + ' ' + SM[r.n].toFixed(1);
      o += `<path d="${d}" stroke="${r.d.col}"${sel != null && r.n !== sel ? ' opacity=".2"' : ''}${r.d.second ? ' stroke-dasharray="5 3"' : ''}/>`; });
    o += '</g>';
    /* valeurs de l'échelle, par-dessus les courbes */
    for (let g = 0; y(g) < H; g += st) o += `<text x="${AX - 8}" y="${y(g) - 4}" text-anchor="end" font-family="Inter,sans-serif" font-size="10.5" font-weight="600" fill="#8a919b" stroke="#fff" stroke-width="3" paint-order="stroke">${g ? '+' + g + ' s' : 'leader'}</text>`;
    /* points : la voiture de devant par-dessus */
    rows.slice().reverse().forEach(r => { const yy = SM[r.n], c = r.d.col;
      o += r.d.second ? `<circle cx="${AX}" cy="${yy}" r="11" fill="#fff" stroke="${c}" stroke-width="4"/>` : `<circle cx="${AX}" cy="${yy}" r="12" fill="${c}" stroke="#fff" stroke-width="2"/>`;
      o += `<text x="${AX}" y="${yy + 4.5}" text-anchor="middle" font-family="Inter,sans-serif" font-size="12" font-weight="700" fill="${r.d.second ? '#111418' : '#fff'}">${r.pos}</text>`;
      if (r.n === sel) o += `<circle cx="${AX}" cy="${yy}" r="16" fill="none" stroke="#2f7cf6" stroke-width="2"/>`; });
    /* cartes */
    const fin = R.E.some(e => e.kind === 'end' && e.at <= T);
    rows.forEach((r, i) => { const cy = CY[i], top = cy - CARD_H / 2, c = r.d.col, h = CARD_H;
      if (Math.abs(cy - SM[r.n]) > 4) o += `<path d="M${AX + 13} ${SM[r.n].toFixed(1)} L${CX - 4} ${cy.toFixed(1)}" stroke="#9aa1aa" stroke-width="1.2" fill="none"/>`;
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
    svgEl.setAttribute('width', W); svgEl.setAttribute('height', H); svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`); svgEl.innerHTML = o;
    hits = { cards: rows.map((r, i) => ({ n: r.n, x0: CX, x1: CX + CW, y0: CY[i] - CARD_H / 2, y1: CY[i] + CARD_H / 2 })), zoom: [{ x: W - 112, y: 23, sign: '-' }, { x: W - 26, y: 23, sign: '+' }] };
  }
  return { draw, state: () => ({ PX, offY }) };
}
