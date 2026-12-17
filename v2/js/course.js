/* Onglet Course : choix de la course, rejeu, carte, liste, fil. */
import F1 from './engine.js';
import { stats } from './api.js';
import { seasonRaces, loadRace, GPS } from './race.js';
import { MapView } from './map.js';
import { GapsView } from './gaps.js';
import { PronosView } from './pronos.js';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = (x, d = 1) => x.toFixed(d).replace('.', ',');
const TYRE = { S: '#e8352b', M: '#f2c230', H: '#e9ecef', I: '#3fae49', W: '#2f7cf6', '?': '#999' };
const say = (t, warn) => { const el = $('#status'); el.hidden = !t; el.textContent = t || ''; el.classList.toggle('warn', !!warn); };

/* ---------- état ---------- */
const App = { R: null, gps: null, T: 0, speed: 1, playing: false, sel: null, view: 'map', s: null, sT: -1, races: [], radios: {} };
window.NF = App; /* pour les contrôles automatiques */
const map = MapView($('#cv'), { onPick: n => select(n) });
const gaps = GapsView($('#v-gaps'), { onPick: n => select(n) });
const pronos = PronosView($('#v-pronos'));
/* choix des pilotes affichés dans Écarts : le bouton dit combien sont masqués */
const pickLabel = () => { const h = gaps.hiddenCount(); $('#pick').textContent = h ? `Pilotes · ${h} masqué${h > 1 ? 's' : ''}` : 'Pilotes'; $('#pick').classList.toggle('on', h > 0); };
$('#pick').onclick = () => gaps.openPicker($('#pickSheet'));
$('#pickClose').onclick = () => { $('#pickSheet').hidden = true; pickLabel(); };
$('#pickSheet').addEventListener('click', () => pickLabel()); pickLabel();

/* ---------- onglets ---------- */
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
  const t = b.dataset.tab; document.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', x === b));
  $('#course').hidden = t !== 'course'; $('#saison').hidden = t !== 'saison';
  if (t === 'saison' && !$('#saison').firstChild) $('#saison').innerHTML = '<iframe id="saisonf" src="../saison.html" title="Saison"></iframe>';
  history.replaceState(null, '', location.pathname + location.search + '#' + t);
});
if (location.hash === '#saison') document.querySelector('[data-tab=saison]').click();
document.querySelectorAll('#views button').forEach(b => b.onclick = () => { App.view = b.dataset.v;
  document.querySelectorAll('#views button').forEach(x => x.setAttribute('aria-selected', x === b));
  ['map', 'gaps', 'pronos'].forEach(v => $('#v-' + v).hidden = v !== App.view); $('#pick').hidden = App.view !== 'gaps'; if (App.view === 'map') map.resize(); frame(0); });

/* ---------- barre du bas : dernier fait, curseur, lecture ---------- */
$('#bottom').innerHTML = `<div class="tick" id="tick" role="button" tabindex="0"></div>
  <div class="brow"><button class="play" id="play" aria-label="Lecture">▶&#xFE0E;</button>
  <div class="scrub" id="scrub" role="slider" aria-label="Moment de la course"><div class="strack" id="strack"></div><div class="sfill" id="sfill"></div><div class="sknob" id="sknob"><span id="sbub"></span></div></div>
  <button class="spd" id="spd">×1</button></div>`;
const SPEEDS = [1, 2, 10, 30];
$('#spd').onclick = () => { App.speed = SPEEDS[(SPEEDS.indexOf(App.speed) + 1) % SPEEDS.length]; $('#spd').textContent = '×' + App.speed; };
$('#play').onclick = () => { App.playing ? pause() : play(); };
{ const sc = $('#scrub'); let drag = false;
  const at = e => { const r = sc.getBoundingClientRect(); return (e.clientX - r.left) / r.width * (App.R?.TEND || 0); };
  sc.addEventListener('pointerdown', e => { if (!App.R) return; drag = true; pause(); sc.setPointerCapture(e.pointerId); sc.classList.add('drag'); seek(at(e)); });
  sc.addEventListener('pointermove', e => { if (drag) seek(at(e)); });
  const up = () => { drag = false; sc.classList.remove('drag'); }; sc.addEventListener('pointerup', up); sc.addEventListener('pointercancel', up); }
/* glisser horizontalement sur la carte : remonter ou avancer le temps (1 px = 2 s) ; le toucher simple reste une sélection */
{ const el = $('#map'); let x0 = null, T0 = 0, moved = false;
  el.addEventListener('pointerdown', e => { x0 = e.clientX; T0 = App.T; moved = false; });
  el.addEventListener('pointermove', e => { if (x0 == null || !App.R) return; const dx = e.clientX - x0; if (!moved && Math.abs(dx) < 12) return;
    if (!moved) { moved = true; pause(); $('#scrub').classList.add('drag'); } seek(T0 + dx * 2); });
  const up = () => { if (moved) { $('#scrub').classList.remove('drag'); setTimeout(() => moved = false, 0); } x0 = null; };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  el.addEventListener('click', e => { if (moved) e.stopImmediatePropagation(); }, true); }

/* ---------- horloge ---------- */
let raf = 0, lastNow = 0;
function loop(now) { raf = 0; if (!App.playing) return; const dt = lastNow ? Math.min(0.1, (now - lastNow) / 1000) : 0; lastNow = now;
  App.T = Math.min(App.R.TEND, App.T + dt * App.speed); frame(dt); if (App.T >= App.R.TEND) pause(); else raf = requestAnimationFrame(loop); }
function play() { if (!App.R || App.playing) return; if (App.T >= App.R.TEND - 1) App.T = 0; App.playing = true; lastNow = 0; raf = requestAnimationFrame(loop); }
function pause() { App.playing = false; }
function seek(t) { if (!App.R) return; App.T = Math.max(0, Math.min(App.R.TEND, t)); frame(0); }
/* pour les contrôles : avancer d'un pas d'horloge sans attendre l'écran */
App.seek = seek; App.play = play; App.pause = pause; App.setSpeed = v => { App.speed = v; $('#spd').textContent = '×' + v; };

function select(n) { App.sel = App.sel === n ? null : n; frame(0); }

/* ---------- une image ---------- */
function frame(dt) {
  const R = App.R; if (!R) return; const T = App.T;
  /* l'état complet est recalculé 10 fois par seconde (ou à chaque saut) ; la carte, elle, bouge à chaque image */
  let slowTick = false;
  if (!App.s || dt === 0 || Math.abs(T - App.sT) >= 0.1 * Math.max(1, App.speed)) { App.s = F1.state(R, T); App.sT = T; slow(); slowTick = true; }
  const s = App.s; App.gps.want(T);
  if (App.view === 'map') map.draw({ R, s, T, dt, gps: App.gps, sel: App.sel });
  else if (App.view === 'gaps') gaps.draw({ R, s, T, dt, sel: App.sel, slowTick });
  else if (App.view === 'pronos' && slowTick) pronos.draw({ R, s, T });
  const p = T / R.TEND * 100; $('#sfill').style.width = p + '%'; $('#sknob').style.left = p + '%';
  $('#sbub').innerHTML = `<b>T${s.lap}</b> ${F1.clock(T)}`; $('#clk').textContent = F1.clock(T);
  $('#play').innerHTML = App.playing ? '❚❚' : '▶&#xFE0E;';
}
/* parties lentes : texte, liste, fil (10 fois par seconde au plus) */
let lastTick = '', lastHead = '', lastList = '';
function slow() {
  const R = App.R, s = App.s, T = App.T, fin = R.E.some(e => e.kind === 'end' && e.at <= T);
  $('#lap').textContent = 'Tour ' + s.lap + '/' + R.N; $('#neu').innerHTML = s.neu ? `<span class="badge">${s.neu.type}</span>` : '';
  const hl = F1.headlines(R, s, R.E); App.hl = hl; const h = hl[0];
  const hh = h ? `<i></i><div><b>${esc(h.text)}</b><p>${esc(h.sub || '')}</p></div>${hl.length > 1 ? `<span class="more">+${hl.length - 1} ›</span>` : ''}` : '<i></i><div><b>Course en cours</b></div>';
  if (hh !== lastHead) { lastHead = hh; $('#head').className = 'head k-' + (h ? h.kind : ''); $('#head').innerHTML = hh; }
  const e = R.E.filter(x => x.at <= T && x.kind !== 'radio').pop(), id = e ? e.at + e.text : '';
  if (id !== lastTick) { lastTick = id; $('#tick').innerHTML = e ? `<span class="tl">T${F1.lapOf(R, e.n ?? R.D[0].n, e.at)}</span> ${esc(e.text)} <span class="tm">fil ›</span>` : 'Le fil de la course <span class="tm">fil ›</span>'; }
  if (App.view === 'map') { const html = listHTML(s, fin); if (html !== lastList) { lastList = html; $('#list').innerHTML = html; } }
}
function listHTML(s, fin) {
  const row = r => { let x = '', cls = 'm';
    if (r.inPit) { x = 'au stand'; cls = 'b'; }
    else if (r.afterNote) { x = `pén. ${r.trackPos}e→${r.pos}e`; cls = 's'; }
    else if (r.iv != null && r.pos > 1 && r.iv < 1.5) { const cl = r.trendSure && r.trend < -0.1; x = fr(r.iv) + (cl ? ' ▲' : ''); cls = cl ? 'g' : ''; }
    else if (!s.neu && !fin && r.self && r.self.word !== 'au rythme') { x = r.self.word === 'plus rapide' ? 'plus vite' : 'plus lent'; cls = r.self.word === 'plus rapide' ? 'a' : 's'; }
    else if (r.pos > 1 && r.iv != null) x = '+' + fr(r.iv);
    const t = r.tyre ? `<i style="background:${TYRE[r.tyre.c]};${r.tyre.c === 'H' ? 'box-shadow:inset 0 0 0 1px #9aa1aa' : ''}">${r.tyre.c}</i>${r.tyre.age}` : '';
    return `<div class="r${r.inPit ? ' pit' : ''}${r.n === App.sel ? ' sel' : ''}" data-n="${r.n}"><span class="p">${r.pos}</span><span class="c${r.d.second ? ' s2' : ''}" style="border-color:${r.d.col}">${esc(r.d.code)}</span><span class="t">${t}</span><span class="x ${cls}">${x}</span></div>`; };
  const half = Math.ceil(s.rows.length / 2); let o = `<div class="cap"><span>Ordre · pneus</span><span>Écart devant · état</span></div>`;
  for (let i = 0; i < half; i++) { o += row(s.rows[i]); o += s.rows[half + i] ? row(s.rows[half + i]) : '<div></div>'; }
  return o;
}
$('#list').addEventListener('click', e => { const r = e.target.closest('.r'); if (r) select(+r.dataset.n); });

/* ---------- le fil complet, et les gros titres du moment ---------- */
function openSheet() {
  const R = App.R; if (!R) return; const T = App.T;
  const hl = (App.hl || []).map(h => `<li class="hl"><span class="l">${h.kind === 'neu' ? 'VSC' : ''}</span><div><b>${esc(h.text)}</b><p>${esc(h.sub || '')}</p></div></li>`).join('');
  const feed = R.E.filter(e => e.at <= T).slice().reverse().map(e => { const lap = F1.lapOf(R, e.n ?? R.D[0].n, e.at);
    if (e.kind === 'radio') { const tx = App.radios[e.url]; return `<li class="radio"><span class="l">T${lap}<small>${F1.clock(e.at)}</small></span><div><button data-url="${esc(e.url)}">▶ ${esc(e.text)}</button>${tx ? `<q lang="en">${esc(tx)}</q>` : ''}</div></li>`; }
    return `<li><span class="l">T${lap}<small>${F1.clock(e.at)}</small></span><div>${esc(e.text)}</div></li>`; }).join('');
  $('#sheetBody').innerHTML = (hl ? `<h3>En ce moment</h3><ol>${hl}</ol>` : '') + `<h3>Le fil</h3><ol>${feed}</ol>`;
  $('#sheet').hidden = $('#shade').hidden = false;
}
const closeSheet = () => { $('#sheet').hidden = $('#shade').hidden = true; };
$('#tick').onclick = openSheet; $('#head').onclick = openSheet; $('#sheetClose').onclick = closeSheet; $('#shade').onclick = closeSheet;
let audio = null; $('#sheetBody').addEventListener('click', e => { const b = e.target.closest('button[data-url]'); if (!b) return; if (audio) audio.pause(); audio = new Audio(b.dataset.url); audio.play().catch(() => {}); });

/* ---------- démarrage ---------- */
async function open(sk) {
  pause(); App.R = null; App.s = null; App.sel = null; say('Chargement de la course…');
  try {
    const R = await loadRace(sk, t => say('Chargement : ' + t + '…'));
    App.R = R; App.gps = GPS(R);
    App.radios = await fetch('../radios/' + sk + '.json').then(r => r.ok ? r.json() : {}).catch(() => ({}));
    $('#strack').innerHTML = R.NEU.map(z => `<i class="sneu" style="left:${z.a / R.TEND * 100}%;width:${Math.max(.6, (z.b - z.a) / R.TEND * 100)}%"></i>`).join('');
    const q = new URLSearchParams(location.search); App.T = q.has('t') ? +q.get('t') : R.TEND;
    if (q.get('sel')) { const d = R.D.find(d => d.code === q.get('sel')); if (d) App.sel = d.n; }
    if (q.get('vue')) document.querySelector(`#views [data-v="${q.get('vue')}"]`)?.click();
    say(''); frame(0);
    App.gps.loadOutline().then(o => { if (o) map.setTrack(o, 'c' + (App.races.find(r => r.sk === sk)?.mk ?? sk)); frame(0); });
    App.gps.want(App.T);
    window.__ready = true;
  } catch (e) { say('Course indisponible : ' + e.message + (/429/.test(e.message) ? ' (trop de requêtes, réessayez dans une minute)' : ''), true); window.__err = e; }
}
(async () => {
  try {
    App.races = await seasonRaces();
    $('#sess').innerHTML = App.races.map(r => `<option value="${r.sk}">${esc(r.name)}</option>`).join('');
    const want = +new URLSearchParams(location.search).get('course'); const sk = App.races.some(r => r.sk === want) ? want : App.races[0]?.sk;
    $('#sess').value = sk; $('#sess').onchange = () => { const q = new URLSearchParams(location.search); q.set('course', $('#sess').value); q.delete('t'); history.replaceState(null, '', '?' + q + location.hash); open(+$('#sess').value); };
    await open(sk);
  } catch (e) { say('OpenF1 ne répond pas et aucune course n\'est en mémoire.', true); window.__err = e; }
})();
addEventListener('resize', () => { map.resize(); frame(0); });
App.stats = stats; App.map = map;
