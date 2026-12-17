import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Plugin que gera o Service Worker (sw.js) no build.
 *
 * Em vez de depender de uma lib (Workbox), coletamos a lista de arquivos
 * gerados pelo Rollup (que têm hash no nome) + os arquivos da pasta public/
 * e injetamos essa lista no SW como "precache". Assim o app funciona 100% offline
 * depois do primeiro acesso.
 */
function serviceWorker(): Plugin {
  const publicFiles = (dir: string): string[] => {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const full = join(d, name);
        if (statSync(full).isDirectory()) walk(full);
        else out.push(relative(dir, full).split('\\').join('/'));
      }
    };
    walk(dir);
    return out;
  };

  return {
    name: 'caderno-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const built = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const files = new Set<string>(['./', './index.html']);
      for (const f of [...built, ...publicFiles('public')]) files.add('./' + f);
      const version = Date.now().toString(36);
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: swSource(version, [...files]),
      });
    },
  };
}

function swSource(version: string, precache: string[]): string {
  return `/* Service Worker gerado no build — Caderno Digital */
const CACHE = 'caderno-${version}';
const SHARE_CACHE = 'caderno-share';
const PRECACHE = ${JSON.stringify(precache, null, 0)};

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('caderno-') && k !== CACHE && k !== SHARE_CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Web Share Target: recebe imagens compartilhadas pela galeria (Android).
async function handleShare(request) {
  const form = await request.formData();
  const cache = await caches.open(SHARE_CACHE);
  for (const key of await cache.keys()) await cache.delete(key);
  let i = 0;
  for (const file of form.getAll('images')) {
    if (file && typeof file === 'object' && 'type' in file) {
      await cache.put('./shared/' + i++, new Response(file, { headers: { 'content-type': file.type || 'image/png' } }));
    }
  }
  const text = [form.get('title'), form.get('text'), form.get('url')].filter(Boolean).join('\\n');
  if (text) await cache.put('./shared/text', new Response(String(text)));
  return Response.redirect('./?share-target=1', 303);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(handleShare(req));
    return;
  }
  if (req.method !== 'GET') return;
  if (req.mode === 'navigate') {
    // network-first: sempre pega a versão mais nova quando online
    event.respondWith(fetch(req).catch(async () => (await caches.match('./index.html')) || (await caches.match('./')) || Response.error()));
    return;
  }
  event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy));
    }
    return res;
  })));
});
`;
}

export default defineConfig({
  // caminhos relativos: o build funciona em qualquer subpasta (GitHub Pages, Netlify, etc.)
  base: './',
  plugins: [serviceWorker()],
  build: {
    target: 'es2020',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 900,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
