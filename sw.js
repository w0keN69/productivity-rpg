// In Track service worker.
// Bump CACHE (and the ?v= in index.html) whenever any asset below changes.
const CACHE = 'in-track-v37';

// Every file the app loads at runtime (app shell + ES modules).
const ASSETS = [
  './',
  './index.html',
  './config.js',
  './manifest.webmanifest',
  './public/icons/favicon-32.png',
  './public/icons/apple-touch-icon.png',
  './public/icons/icon-192.png',
  './public/icons/icon-512.png',
  './public/icons/maskable-192.png',
  './public/icons/maskable-512.png',
  './public/runner/rookie.png',
  './public/runner/club.png',
  './public/runner/pro.png',
  './public/runner/blaze.png',
  './public/runner/parts/parts.json',
  './public/runner/parts/armFar.png',
  './public/runner/parts/armNear.png',
  './public/runner/parts/legFar.png',
  './public/runner/parts/legFarStripe.png',
  './public/runner/parts/legFarShoeStripe.png',
  './public/runner/parts/legFarSpikes.png',
  './public/runner/parts/legNear.png',
  './public/runner/parts/legNearStripe.png',
  './public/runner/parts/legNearShoeStripe.png',
  './public/runner/parts/legNearSpikes.png',
  './public/runner/parts/torso.png',
  './public/runner/parts/torsoStripe.png',
  './public/runner/parts/torsoBib.png',
  './public/runner/parts/waist.png',
  './public/runner/parts/head.png',
  './public/runner/parts/hair.png',
  './public/runner/parts/headwear.png',
  './public/intro/tile.webp',
  './public/intro/ring.png',
  './public/intro/dot.png',
  './public/intro/line.png',
  './public/fonts/kanit-latin-900-italic.woff2',
  './core/store.js',
  './data/defaults.js',
  './utils/date.js',
  './services/auth.js',
  './services/avatar.js',
  './services/cloudGame.js',
  './services/cloudHistory.js',
  './services/cloudRewards.js',
  './services/cloudSync.js',
  './services/game.js',
  './services/migration.js',
  './services/runner.js',
  './services/storage.js',
  './ui/app.js',
  './ui/focus.js',
  './ui/helpers.js',
  './ui/icons.js',
  './ui/intro.js',
  './ui/introTimeline.js',
  './ui/styles.css',
  './ui/templates.js',
  './ui/theme.js',
  './ui/viewModel.js',
  './ui/runner/avatar.js',
  './ui/runner/race.js',
  './ui/runner/scene.js',
  './ui/runner/sprites.js',
  './ui/screens/profile.js',
  './ui/screens/progress.js',
  './ui/screens/quests.js',
  './ui/screens/shop.js',
  './ui/screens/today.js',
  './ui/sheets/creator.js',
  './ui/sheets/focus.js',
  './ui/sheets/habit.js',
  './ui/sheets/notes.js',
  './ui/sheets/runner.js'
];

// Install: pre-cache the shell. cache:'reload' bypasses the HTTP cache so a
// new cache never stores stale modules (old + new modules mixed would crash).
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

// Activate: drop caches from older versions and take control of open pages.
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// Fetch (same-origin GETs only): cache-first, refreshed in the background; offline falls back to index.html.
// ignoreSearch lets versioned URLs (app.js?v=26) hit the
// un-versioned entries pre-cached above, so they also work offline.
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  // Same-origin only: Supabase REST/auth and the CDN are left to the browser,
  // so API reads are never cached or served stale.
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(cached => {
      // 'no-cache' revalidates with the server (ETag) instead of reusing the browser's
      // HTTP cache (GitHub Pages sends max-age=600), so an old file can never be
      // written into the new cache and mix versions.
      const network = fetch(event.request, {cache: 'no-cache'}).then(response => {
        if (response.ok) {
          const copy = response.clone();
          // A failed cache write must not become an unhandled rejection.
          caches.open(CACHE).then(cache => cache.put(event.request, copy)).catch(() => {});
        }
        return response;
      });
      if (cached) {
        // Served from cache; an offline background refresh failing is expected.
        network.catch(() => {});
        return cached;
      }
      return network.catch(() => caches.match('./index.html'));
    })
  );
});
