// Relais de transcription des radios F1 (Cloudflare Worker + Workers AI).
// GET /?url=<fichier audio livetiming.formula1.com>  →  {"en": "...", "fr": "..."}
// Chaque radio n'est transcrite qu'une fois : le résultat est gardé en cache.
// Liaison requise dans les réglages du Worker : Workers AI, nommée AI.

const ORIGINES = ['https://loubardin.github.io'];
const SOURCE = 'https://livetiming.formula1.com/static/';

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ORIGINES.includes(origin) ? origin : ORIGINES[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Content-Type': 'application/json; charset=utf-8',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    const url = new URL(request.url).searchParams.get('url') || '';
    if (!url.startsWith(SOURCE)) {
      return new Response(JSON.stringify({ erreur: 'adresse refusée' }), { status: 400, headers: cors });
    }

    const cle = new Request('https://cache.radio/?u=' + encodeURIComponent(url));
    const deja = await caches.default.match(cle);
    if (deja) return new Response(deja.body, { headers: cors });

    const audio = await fetch(url);
    if (!audio.ok) {
      return new Response(JSON.stringify({ erreur: 'audio introuvable' }), { status: 502, headers: cors });
    }
    const octets = [...new Uint8Array(await audio.arrayBuffer())];

    const t = await env.AI.run('@cf/openai/whisper', { audio: octets });
    const en = (t && t.text ? t.text : '').trim();
    let fr = '';
    if (en) {
      const tr = await env.AI.run('@cf/meta/m2m100-1.2b', { text: en, source_lang: 'english', target_lang: 'french' });
      fr = (tr && tr.translated_text ? tr.translated_text : '').trim();
    }

    const corps = JSON.stringify({ en, fr });
    ctx.waitUntil(caches.default.put(cle, new Response(corps, { headers: { 'Cache-Control': 'public, max-age=31536000' } })));
    return new Response(corps, { headers: cors });
  },
};
