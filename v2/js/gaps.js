/* Onglet Écarts (essai d'après le croquis) :
   - un trait vertical = maintenant ; chaque voiture = un point à son écart avec le leader ;
   - à gauche de chaque point, sa courbe d'écart au leader sur les dernières minutes (le passé à gauche) ;
   - à droite, une carte : code + écart devant / pneu / rythme ;
   - un trou de plus de CUT s est raccourci et marqué d'une pastille avec l'écart réel.
   Positions lissées dans le temps (pas image par image). */
import F1 from './engine.js';

const TYRE = { S: '#e8352b', M: '#f2c230', H: '#e9ecef', I: '#3fae49', W: '#2f7cf6', '?': '#999' };
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = (x, d = 1) => x.toFixed(d).replace('.', ',');
const COND = "'Barlow Condensed','Roboto Condensed','Arial Narrow','Liberation Sans Narrow',sans-serif";

export function GapsView(box, { onPick } = {}) {
  const CUT = 2, CARD = 60, PILL = 30, WIN = 180, SPX = 7, BAND = 64; /* coupure 2 s ; carte 60 px ; historique 3 min ; 7 px par seconde ; courbe ±64 px */
  const SM = {}; let hist = {}, histT = -1, layout = null;
  box.addEventListener('click', e => { const c = e.target.closest('[data-n]'); if (c) onPick && onPick(+c.dataset.n); });

  /* historique de chaque pilote : évolution de son écart au leader actuel (seule la variation compte),
     coupée pendant ses propres arrêts et aux sauts brutaux */
  function history(R, s, T) {
    const L = s.rows[0]; if (!L) return {}; const out = {};
    for (const r of s.rows) { const pits = R.PIT[r.n] || [], pts = []; let prev = null;
      for (let t = T - WIN; t <= T + .01; t += 3) { if (t < 0) { pts.push(null); continue; }
        if (pits.some(p => t >= p.inn - 6 && t <= p.out + 20) || (R.PIT[L.n] || []).some(p => t >= p.inn - 6 && t <= p.out + 20)) { pts.push(null); prev = null; continue; }
        const a = F1.gapAt(R, r.n, t), b = F1.gapAt(R, L.n, t);
        if (typeof a !== 'number' || typeof b !== 'number') { pts.push(null); prev = null; continue; }
        const v = a - b; if (prev != null && Math.abs(v - prev) > 6) pts.push(null); pts.push([t, v]); prev = v; }
      out[r.n] = pts; }
    return out;
  }

  function draw({ R, s, T, dt, sel, slowTick }) {
    const W = box.clientWidth; if (!W) return;
    const rows = s.rows.filter(r => r.gapNum != null);
    if (slowTick || histT < 0 || Math.abs(T - histT) > 30) { hist = history(R, s, T); histT = T; }
    /* une carte par pilote, le point en face ; un trou de plus de CUT s ajoute une pastille avec l'écart réel */
    const AX = Math.round(W * .36), TOP = 86, CX = AX + 22, CW = W - CX - 12;
    /* points : à leur vrai écart (PX px par seconde) ; un trou de plus de CUT s est raccourci et marqué d'une pastille */
    const PX = 40, GAP = 6, S = CARD - 8 + GAP; /* carte 52 px + 6 px d'espace */
    const Y = [], brk = []; let yy = TOP;
    rows.forEach((r, i) => { if (i) { const d = Math.max(0, r.gapNum - rows[i - 1].gapNum); if (d > CUT) { brk.push({ i, d }); yy += CUT * PX + PILL; } else yy += d * PX; } Y.push(yy); });
    /* cartes : chacune voudrait être centrée sur son point ; trop serrées, elles s'écartent autour du groupe
       (régression isotone : on garde l'ordre et l'espace minimal en bougeant les cartes le moins possible) */
    const want = Y.map((v, i) => v - i * S), blocks = [];
    want.forEach((v, i) => { blocks.push({ sum: v, n: 1, from: i }); while (blocks.length > 1) { const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
        if (a.sum / a.n <= b.sum / b.n) break; a.sum += b.sum; a.n += b.n; blocks.pop(); } });
    const CY = []; blocks.forEach(b => { for (let j = 0; j < b.n; j++) CY[b.from + j] = b.sum / b.n + (b.from + j) * S; });
    const lift = Math.max(0, TOP - CY[0]); for (let i = 0; i < CY.length; i++) CY[i] += lift;
    const k = dt ? Math.min(1, dt * 6) : 1, SC = {};
    rows.forEach((r, i) => { SM[r.n] = SM[r.n] == null || !dt ? Y[i] : SM[r.n] + (Y[i] - SM[r.n]) * k;
      const key = 'c' + r.n; SM[key] = SM[key] == null || !dt ? CY[i] : SM[key] + (CY[i] - SM[key]) * k; SC[r.n] = SM[key]; });
    const H = Math.max(box.clientHeight, Math.max(Y[Y.length - 1] || 0, CY[CY.length - 1] || 0) + CARD);
    const x = t => 8 + (t - (T - WIN)) / WIN * (AX - 16);
    let o = '';
    /* trait « maintenant » et pastille du haut */
    o += `<line x1="${AX}" y1="${TOP - 18}" x2="${AX}" y2="${H - 6}" stroke="#111418" stroke-width="2.5" stroke-linecap="round"/>`;
    const neu = s.neu, pill = `T${s.lap} · ${F1.clock(T)}`;
    o += `<rect x="${AX - 58}" y="8" width="116" height="30" rx="15" fill="${neu ? '#f2c230' : '#111418'}"/><text x="${AX}" y="28.5" text-anchor="middle" font-family="${COND}" font-size="18" font-weight="700" fill="${neu ? '#111418' : '#fff'}">${esc(neu ? neu.type + ' · ' + pill : pill)}</text>`;
    /* repères de temps de l'historique */
    for (let m = 1; m <= WIN / 60; m++) { const xx = x(T - m * 60); o += `<line x1="${xx}" y1="${TOP - 30}" x2="${xx}" y2="${H}" stroke="#eef0f2" stroke-width="1"/>`;
      if (m < WIN / 60) o += `<text x="${xx}" y="${TOP - 34}" text-anchor="middle" font-family="Inter,sans-serif" font-size="10.5" fill="#9aa1aa">−${m} min</text>`; }
    /* courbes : épaisseur réglée sur le groupe ; le dernier point = le point lissé */
    o += '<g fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">';
    rows.slice().reverse().forEach(r => { const pts = hist[r.n] || []; let d = '', pen = false;
      const now = r.gapNum - rows[0].gapNum, base = SM[r.n];
      /* au-dessus du point = il était plus près du leader ; en dessous = il était plus loin (la courbe qui monte vers le point = il revient) */
      pts.forEach(p => { if (!p) { pen = false; return; } const yy = base + Math.max(-BAND, Math.min(BAND, (p[1] - now) * SPX)); d += (pen ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + yy.toFixed(1); pen = true; });
      if (pen) d += 'L' + AX + ' ' + base.toFixed(1);
      const op = sel != null && r.n !== sel ? .25 : 1;
      o += `<path d="${d}" stroke="${r.d.col}" opacity="${op}"${r.d.second ? ' stroke-dasharray="5 3"' : ''}/>`; });
    o += '</g>';
    /* pastilles de coupure */
    brk.forEach(({ i, d }) => { const ym = (SM[rows[i - 1].n] + SM[rows[i].n]) / 2;
      o += `<rect x="${AX - 27}" y="${ym - 11}" width="54" height="22" rx="11" fill="#111418"/><text x="${AX}" y="${ym + 4.5}" text-anchor="middle" font-family="Inter,sans-serif" font-size="12.5" font-weight="700" fill="#fff">${fr(d)} s</text>`; });
    /* points : la voiture de devant par-dessus */
    rows.slice().reverse().forEach(r => { const yy = SM[r.n], c = r.d.col;
      o += r.d.second ? `<circle cx="${AX}" cy="${yy}" r="11" fill="#fff" stroke="${c}" stroke-width="4"/>` : `<circle cx="${AX}" cy="${yy}" r="12" fill="${c}" stroke="#fff" stroke-width="2"/>`;
      o += `<text x="${AX}" y="${yy + 4.5}" text-anchor="middle" font-family="Inter,sans-serif" font-size="12" font-weight="700" fill="${r.d.second ? '#111418' : '#fff'}">${r.pos}</text>`;
      if (r.n === sel) o += `<circle cx="${AX}" cy="${yy}" r="16" fill="none" stroke="#2f7cf6" stroke-width="2"/>`; });
    /* cartes */
    rows.forEach(r => { const yy = SC[r.n], top = yy - 26, c = r.d.col, h = 52;
      if (Math.abs(yy - SM[r.n]) > 4) o += `<path d="M${AX + 13} ${SM[r.n]} L${CX - 4} ${yy}" stroke="#9aa1aa" stroke-width="1.2" fill="none"/>`;
      const fin = r.afterNote;
      const l1 = r.inPit ? ['au stand', '#2f7cf6'] : fin ? [`pén. ${r.trackPos}e→${r.pos}e`, '#d81f26'] : r.pos === 1 ? ['leader', '#6a7280'] : r.iv != null ? [(r.trend != null && r.trend < -0.1 ? '▲ ' : '') + '+' + fr(r.iv) + ' s', r.trend != null && r.trend < -0.1 ? '#0f9d58' : '#111418'] : ['', '#111418'];
      const l3 = s.neu ? ['neutralisé', '#9aa1aa'] : r.self && r.self.word !== 'gère' ? [r.self.word, r.self.word === 'attaque' ? '#0f9d58' : '#d81f26'] : r.pace != null ? [(r.pace <= 0 ? '▲ ' : '▼ ') + fr(Math.abs(r.pace)) + ' s/t', r.pace <= 0 ? '#0f9d58' : '#d81f26'] : ['', '#9aa1aa'];
      const CODE = 70;
      o += `<g data-n="${r.n}" style="cursor:pointer"${sel != null && r.n !== sel ? ' opacity=".45"' : ''}>`;
      o += `<rect x="${CX}" y="${top}" width="${CW}" height="${h}" rx="9" fill="#fff" stroke="${r.n === sel ? '#2f7cf6' : '#dfe2e6'}" stroke-width="${r.n === sel ? 2 : 1.2}"/>`;
      o += `<rect x="${CX}" y="${top}" width="5" height="${h}" rx="2.5" fill="${c}"/>`;
      o += `<text x="${CX + 14}" y="${top + 36}" font-family="${COND}" font-size="30" font-weight="700" fill="${r.inPit ? '#2f7cf6' : '#111418'}">${esc(r.d.code)}</text>`;
      o += `<line x1="${CX + CODE + 6}" y1="${top + 6}" x2="${CX + CODE + 6}" y2="${top + h - 6}" stroke="#e6e8eb" stroke-width="1"/>`;
      const tx = CX + CODE + 14, rh = h / 3;
      o += `<text x="${tx}" y="${top + rh * .5 + 5}" font-family="Inter,sans-serif" font-size="13" font-weight="700" fill="${l1[1]}">${esc(l1[0])}</text>`;
      if (r.tyre) o += `<circle cx="${tx + 7}" cy="${top + rh * 1.5}" r="7" fill="${TYRE[r.tyre.c]}"${r.tyre.c === 'H' ? ' stroke="#9aa1aa" stroke-width="1"' : ''}/><text x="${tx + 7}" y="${top + rh * 1.5 + 3.5}" text-anchor="middle" font-family="Inter,sans-serif" font-size="9" font-weight="700" fill="#111">${r.tyre.c}</text>`
        + `<text x="${tx + 19}" y="${top + rh * 1.5 + 4.5}" font-family="Inter,sans-serif" font-size="12.5" font-weight="500" fill="#6a7280">${r.tyre.age} tours${r.mustStop && !fin ? ' · arrêt à faire' : ''}</text>`;
      o += `<text x="${tx}" y="${top + rh * 2.5 + 4.5}" font-family="Inter,sans-serif" font-size="12.5" font-weight="600" fill="${l3[1]}">${esc(l3[0])}</text>`;
      o += '</g>'; });
    box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="display:block">${o}</svg>`;
    layout = { dots: rows.map(r => ({ n: r.n, y: SM[r.n] })) };
  }
  return { draw, layout: () => layout };
}
