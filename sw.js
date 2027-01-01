// GoTogether Service Worker — enables PWA installation and offline local play
const CACHE_NAME = 'gotogether-shell-v13';
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/src/style.css',
  '/src/tsumego.css',
  '/src/main.js',
  '/src/game.js',
  '/src/confirm-move.js',
  '/src/sound.js',
  '/src/history.js',
  '/src/clock.js',
  '/src/chat.js',
  '/src/rank.js',
  '/src/calls.js',
  '/src/matchmaking.js',
  '/src/tsumego-board.js',
  '/src/tsumego-engine.js',
  '/src/tsumego-matcher.js',
  '/src/tsumego-missed.js',
  '/src/tsumego-categories.js',
  '/src/tsumego-progress.js',
  '/src/tsumego-relevance.js',
  '/src/tsumego-videos.js',
  '/src/tsumego-view.js',
  '/src/tsumego-worker.js',
  '/src/joseki-engine.js',
  '/src/joseki-radar.js',
  '/src/joseki-view.js',
  '/src/katago-bridge.js',
  '/src/coach-llm.js',
  '/src/postgame.js',
  '/src/review-engine.js',
  '/src/review-view.js',
  '/data/sample-review.json',
  '/vendor/goban-engine.js',
  '/vendor/goban-module.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && url.pathname === '/' && !url.search) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => caches.match('/index.html').then((cached) => cached || caches.match('/'))),
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request)),
  );
});
