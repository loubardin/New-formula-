/* Hors ligne : l'appli elle-même (pages, scripts, styles) est gardée sur le téléphone.
   Réseau d'abord (toujours la dernière version publiée), mémoire si le réseau manque.
   Les réponses OpenF1 ont leur propre mémoire (js/api.js), le service worker ne les touche pas. */
const SHELL = 'shell-' + new URL(location).searchParams.get('b');
const FILES = ['./', 'index.html', 'css/app.css', 'js/course.js', 'js/engine.js', 'js/model.js', 'js/gaps.js', 'js/predict.js', 'js/pronos.js', 'js/trends.js', 'js/stats.js', 'js/practice.js', 'js/relais.js', 'js/bonus.js', 'js/api.js', 'js/race.js', 'js/map.js', 'version.json'];
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('shell-') && k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  /* cache:'no-cache' : on redemande toujours au serveur (réponse 304 légère si rien n'a changé) ; sinon le cache HTTP de GitHub Pages (10 min) servait d'anciens fichiers */
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok && !u.pathname.endsWith('version.json')) { const c = r.clone(); caches.open(SHELL).then(x => x.put(e.request, c)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
