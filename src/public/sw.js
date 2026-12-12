/* Agent Hub Mobile PWA Service Worker
 * Security & freshness contract:
 *   - Caches ONLY public static shell assets (/assets/*, /manifest.webmanifest, /favicon.svg).
 *   - NEVER caches /api/*, /events, /mcp, /health, or any non-GET / credentialed dynamic response.
 *   - Uses network-first so server upgrades take effect immediately without sticky stale bundles.
 */
const CACHE_NAME = 'ahub-shell-v3';
const SHELL_ASSETS = [
  '/manifest.webmanifest',
  '/favicon.svg',
  '/assets/app.css',
  '/assets/studio.css',
  '/assets/studio.js',
  '/assets/app-icon-192.png',
  '/assets/app-icon-512.png',
];

const OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0d0e11" />
  <title>Agent Hub · Offline</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0d0e11; color: #f2f3f5; font-family: system-ui, -apple-system, sans-serif; padding: 24px; }
    main { max-width: 380px; background: #191c22; border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 24px; text-align: center; }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0 0 16px; color: #a5acb8; font-size: 14px; line-height: 1.5; }
    a { display: inline-block; padding: 10px 18px; border-radius: 8px; background: #bd4322; color: #fff; text-decoration: none; font-weight: 600; font-size: 14px; }
  </style>
</head>
<body>
  <main>
    <h1>Agent Hub is unreachable</h1>
    <p>Make sure your local Agent Hub server is running and your LAN or Tailscale connection is active, then reload.</p>
    <a href="/">Reconnect</a>
  </main>
</body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('ahub-shell-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isDynamicPath(pathname) {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/events' ||
    pathname === '/mcp' ||
    pathname === '/health'
  );
}

function isStaticShellPath(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/favicon.svg'
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('authorization')) return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isDynamicPath(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(OFFLINE_HTML, {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
          }),
      ),
    );
    return;
  }

  if (isStaticShellPath(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(request)),
    );
  }
});
