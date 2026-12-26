/* Krikbuzz Live — Lightweight Service Worker for offline scorecard shell */
'use strict';

const CACHE_NAME = 'krikbuzz-shell-v15';
const SHELL = [
  '/',
  '/index.html',
  '/style.css?v=14',
  '/app.js?v=14',
  '/favicon.svg',
  '/manifest.json',
  '/images/four_cut.webp',
  '/images/six_cut.webp',
  '/images/Neon 4 Runs Cricket Celebration.png',
  '/images/Cinematic Cricket SIX Celebration.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('push', (event) => {
  const d = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(d.title || 'Krikbuzz Live', {
    body: d.body, tag: d.tag, icon: '/images/logo.avif',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/'));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.startsWith('/ws')) return;

  // Network-first for API matches snapshot so offline users still see the last scorecard
  if (url.pathname === '/api/matches') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  if (url.pathname.startsWith('/api/')) return;

  // Stale-while-revalidate for static assets & images
  event.respondWith(
    caches.match(req).then((cached) => {
      const fetchPromise = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});