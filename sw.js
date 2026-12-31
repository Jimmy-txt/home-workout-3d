// 第一次打開時把所有檔案存下來，之後先用存下來的，沒有網路也能開。
const VERSION = '0e2fa487bf';
const CACHE = `home-workout-${VERSION}`;
const FILES = [
  "./",
  "manifest.webmanifest",
  "assets/local-6cdbd824.js",
  "assets/app-df36cbbe.js",
  "assets/app-beb25266.css",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "model/human-muscle-rig.json",
  "model/human-muscle-rig.meshopt.glb",
  "model/human-muscle-rig.motion.json",
  "model/human-muscle-rig.setup.pullup_bar.glb"
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES.map((f) => new Request(f, { cache: 'no-cache' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('home-workout-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request.mode === 'navigate' ? './' : request, { ignoreSearch: true });
    return hit || fetch(request);
  })());
});
