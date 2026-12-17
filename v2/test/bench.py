"""Banc d'essai de l'appli v2 : OpenF1 simulé à partir d'un fichier .f1.json.gz, mesures dans Chrome sans écran.
Usage : python3 bench.py <fichier.f1.json.gz> <dossier captures> [étapes...]"""
import sys, json, gzip, time, asyncio, re
from urllib.parse import unquote, urlsplit
from playwright.async_api import async_playwright

DATA = json.load(gzip.open(sys.argv[1]))['api']; OUT = sys.argv[2]; STEPS = sys.argv[3:] or ['shots', 'fluid', 'offline']
BASE = 'http://127.0.0.1:8766/v2/index.html'
# toutes les réponses fusionnées par point d'accès (le GPS compact {cols, rows} redevient une liste d'objets)
FULL = {}
for k, v in DATA.items():
    ep = k.split('?')[0]
    if isinstance(v, dict) and 'rows' in v: v = [dict(zip(v['cols'], r)) for r in v['rows']]
    if ep == 'position' and 'date' in k: continue
    if ep in ('sessions', 'meetings'): FULL[k] = v; continue
    FULL.setdefault(ep, []).extend(v)
for ep in ('location',):
    seen = set(); FULL[ep] = [r for r in sorted(FULL[ep], key=lambda r: r['date']) if not ((r['date'], r['driver_number']) in seen or seen.add((r['date'], r['driver_number'])))]
OPS = [('>=', lambda a, b: a >= b), ('<=', lambda a, b: a <= b), ('>', lambda a, b: a > b), ('<', lambda a, b: a < b), ('=', lambda a, b: a == b)]
def norm(v):
    if re.match(r'^-?\d+(\.\d+)?$', v): return float(v)
    return v.replace('+00:00', '').replace('Z', '')
def answer(url):
    u = urlsplit(url); ep = u.path.rsplit('/', 1)[-1]; q = unquote(u.query)
    key = ep + '?' + u.query
    for k in (key, ep + '?' + q):
        if k in FULL: return FULL[k]
    if ep in ('sessions', 'meetings'):
        return FULL.get(f'{ep}?year=2026' + ('&session_name=Race' if 'Race' in q else ''), [])
    rows = FULL.get(ep); 
    if rows is None: return None
    conds = []
    for part in q.split('&'):
        for op, f in OPS:
            if op in part:
                a, b = part.split(op, 1); conds.append((a, f, norm(b))); break
    def ok(r):
        for a, f, b in conds:
            v = r.get(a)
            if v is None:
                if a in ('session_key', 'meeting_key'): continue
                return False
            v = float(v) if isinstance(v, (int, float)) else norm(str(v))
            if isinstance(b, float) and not isinstance(v, float): return False
            if not f(v, b): return False
        return True
    return [r for r in rows if ok(r)]

LOG = []
async def route(r):
    try: cid = id(r.request.frame.page.context)
    except Exception: cid = 0
    LOG.append((time.time(), r.request.url, cid))
    a = answer(r.request.url)
    if a is None: await r.fulfill(status=404, body='[]'); return
    await r.fulfill(status=200, content_type='application/json', body=json.dumps(a), headers={'access-control-allow-origin': '*'})

M = {'arret': 3128.6, 'vsc': 3448.6, 'fin': 5268.6}
def rate_report():
  out = {}
  for cid in sorted(set(x[2] for x in LOG)):
    t = sorted(x[0] for x in LOG if x[2] == cid); m1 = max((sum(1 for y in t if 0 <= y - x < 1.0) for x in t), default=0); m60 = max((sum(1 for y in t if 0 <= y - x < 60) for x in t), default=0)
    out[f'téléphone {len(out) + 1}'] = {'requêtes': len(t), 'max sur 1 s': m1, 'max sur 60 s': m60}
  return out

async def main():
    res = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        async def ctxw(w):
            c = await b.new_context(viewport={'width': w, 'height': 812}, device_scale_factor=2, is_mobile=True, has_touch=True, service_workers='allow')
            await c.route('https://api.openf1.org/**', route)
            await c.route('https://fonts.googleapis.com/**', lambda r: r.abort()); await c.route('https://fonts.gstatic.com/**', lambda r: r.abort())
            return c
        errs = []
        async def page(c, q, tag):
            pg = await c.new_page()
            pg.on('console', lambda m: errs.append((tag, m.type, m.text)) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_FAILED' not in m.text else None)
            pg.on('pageerror', lambda e: errs.append((tag, 'pageerror', str(e))))
            await pg.goto(BASE + q); await pg.wait_for_function('window.__ready||window.__err', timeout=180000)
            await pg.wait_for_function('NF.map.hasTrack() && NF.gps.have(NF.T)', timeout=180000)
            await pg.wait_for_timeout(400); await pg.evaluate('NF.seek(NF.T)'); await pg.wait_for_timeout(150)
            return pg
        if 'shots' in STEPS:
            for w in (375, 430):
                c = await ctxw(w)
                for m, sel in (('arret', 'HAM'), ('vsc', 'NOR'), ('fin', '')):
                    pg = await page(c, f'?course=11436&t={M[m]}' + (f'&sel={sel}' if sel else ''), f'{m}-{w}')
                    await pg.wait_for_timeout(900); await pg.evaluate('NF.seek(NF.T)'); await pg.wait_for_timeout(100)
                    await pg.screenshot(path=f'{OUT}/{m}-{w}.png')
                    if m == 'fin' and w == 375:
                        res['ordre affiché à l\'arrivée'] = await pg.evaluate("[...document.querySelectorAll('#list .r')].map(r=>[+r.querySelector('.p').textContent, r.querySelector('.c').textContent]).sort((a,b)=>a[0]-b[0]).map(x=>x[1]).join(' ')")
                    await pg.close()
                await c.close()
        if 'fluid' in STEPS:
            c = await ctxw(375); pg = await page(c, f'?course=11436&t={M["arret"] - 200}', 'fluid')
            await pg.evaluate('NF.gps.loadAll()'); await pg.wait_for_timeout(500)
            for sp, dur in ((1, 6000), (30, 6000)):
                await pg.evaluate(f'NF.setSpeed({sp}); NF.play()')
                r = await pg.evaluate('''dur => new Promise(res => { const fr = [], jumps = []; let last = null, t0 = performance.now(), prev = null, maxd = 0;
                  const step = now => { const cars = NF.map.carsOnScreen(); if (last != null) fr.push(now - last); last = now;
                    if (prev) cars.forEach(c => { const p = prev[c.n]; if (p) { const d = Math.hypot(c.x - p[0], c.y - p[1]); maxd = Math.max(maxd, d); if (d > 30) jumps.push(d); } });
                    prev = {}; cars.forEach(c => prev[c.n] = [c.x, c.y]); if (now - t0 < dur) requestAnimationFrame(step); else { fr.sort((a, b) => a - b);
                    res({ images: fr.length, 'image médiane ms': +fr[fr.length >> 1].toFixed(1), 'image p95 ms': +fr[Math.floor(fr.length * .95)].toFixed(1), 'image max ms': +fr[fr.length - 1].toFixed(1), 'déplacement max px/image': +maxd.toFixed(1), 'sauts > 30 px': jumps.length }); } };
                  requestAnimationFrame(step); })''', dur)
                await pg.evaluate('NF.pause()'); res[f'fluidité ×{sp}'] = r
            await c.close()
        if 'offline' in STEPS:
            c = await ctxw(375); pg = await page(c, f'?course=11436&t={M["vsc"]}', 'online')
            await pg.wait_for_function('navigator.serviceWorker.controller || navigator.serviceWorker.ready', timeout=20000)
            await pg.reload(); await pg.wait_for_function('window.__ready||window.__err', timeout=60000); await pg.wait_for_timeout(1500)
            n_before = len(LOG); await c.set_offline(True); await c.unroute('https://api.openf1.org/**')
            await c.route('https://api.openf1.org/**', lambda r: r.abort('internetdisconnected'))
            pg2 = await c.new_page(); pg2.on('pageerror', lambda e: errs.append(('offline', 'pageerror', str(e))))
            ok = True
            try:
                await pg2.goto(BASE + f'?course=11436&t={M["vsc"]}'); await pg2.wait_for_function('window.__ready||window.__err', timeout=60000)
                await pg2.wait_for_function('NF.map.hasTrack() && NF.gps.have(NF.T)', timeout=30000); await pg2.wait_for_timeout(600)
                await pg2.screenshot(path=f'{OUT}/horsligne-375.png')
                res['hors ligne'] = await pg2.evaluate("({ prête: !!window.__ready, erreur: window.__err ? String(window.__err) : null, voitures_sur_carte: NF.map.carsOnScreen().length, lignes_liste: document.querySelectorAll('#list .r').length, depuis_mémoire: NF.stats.mem + NF.stats.stale })")
            except Exception as e: ok = False; res['hors ligne'] = 'ÉCHEC : ' + str(e)[:200]
            await c.close()
        res['débit OpenF1'] = rate_report(); res['erreurs JS'] = errs
        await b.close()
    print(json.dumps(res, ensure_ascii=False, indent=1))
asyncio.run(main())
