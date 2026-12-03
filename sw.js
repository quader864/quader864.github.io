// ==============================================================================
// Quader Portfolio - Scalable High-Performance Offline Service Worker
// Version: v5.2.1
// Architecture: Multi-Tier Cache-First / Stale-While-Revalidate with SPA Fallback
// & 6-Hour Periodic Background Sync API for Autonomous Device-Side Checks
// ==============================================================================

const SW_VERSION = 'v5.2.1';
const CACHE_SHELL = `quader-shell-${SW_VERSION}`;
const CACHE_ASSETS = `quader-assets-${SW_VERSION}`;
const CACHE_IMAGES = `quader-images-${SW_VERSION}`;
const CACHE_FONTS = `quader-fonts-${SW_VERSION}`;
const CACHE_API = `quader-api-${SW_VERSION}`;

const CURRENT_CACHES = [
  CACHE_SHELL,
  CACHE_ASSETS,
  CACHE_IMAGES,
  CACHE_FONTS,
  CACHE_API
];

// Essential application shell resources to precache immediately
const PRECACHE_SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/manifest.json?v=5.1',
  '/offline.html',
  '/sitemap.xml',
  '/robots.txt',
  '/logo.svg?v=5.1',
  '/favicon.ico?v=5.1',
  '/icon-192.png?v=5.1',
  '/icon-512.png?v=5.1',
  '/icon-maskable-192.png?v=5.1',
  '/icon-maskable-512.png?v=5.1',
  '/apple-touch-icon.png?v=5.1',
  '/quader_picture.webp',
  '/fonts/inter-400-6.woff2',
  '/fonts/inter-600-20.woff2',
  '/fonts/inter-700-27.woff2',
  '/fonts/jetbrains-mono-500-33.woff2',
  '/fonts/space-grotesk-600-42.woff2'
];

// ------------------------------------------------------------------------------
// 1. Install Event: Precache app shell and immediately activate
// ------------------------------------------------------------------------------
self.addEventListener('install', (event) => {
  console.log(`[SW] Installing Service Worker ${SW_VERSION}...`);
  self.skipWaiting();

  event.waitUntil(
    (async () => {
      try {
        const shellCache = await caches.open(CACHE_SHELL);
        await Promise.allSettled(
          PRECACHE_SHELL_URLS.map(async (url) => {
            try {
              const request = new Request(url, { cache: 'reload' });
              const response = await fetch(request);
              if (response && (response.ok || response.type === 'opaque')) {
                await shellCache.put(request, response);
              }
            } catch (err) {
              console.debug(`[SW Precache] Optional resource skipped: ${url}`);
            }
          })
        );
        console.log(`[SW] Precache shell completed for ${SW_VERSION}`);
      } catch (err) {
        console.warn('[SW] Precache encountered non-fatal error:', err);
      }
    })()
  );
});

// ------------------------------------------------------------------------------
// 2. Activate Event: Clean up outdated caches & claim all open clients immediately
// ------------------------------------------------------------------------------
self.addEventListener('activate', (event) => {
  console.log(`[SW] Activating Service Worker ${SW_VERSION}...`);

  event.waitUntil(
    (async () => {
      // 1. Purge older versions of caches
      const cacheKeys = await caches.keys();
      await Promise.all(
        cacheKeys.map(async (key) => {
          if (!CURRENT_CACHES.includes(key) && key.startsWith('quader-')) {
            console.log(`[SW] Purging obsolete cache: ${key}`);
            await caches.delete(key);
          }
        })
      );

      // 2. Claim all open browser tabs immediately
      await self.clients.claim();
      console.log(`[SW] Claimed all clients under ${SW_VERSION}`);

      // 3. Notify active window tabs
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const client of clients) {
        client.postMessage({ type: 'SW_ACTIVATED', version: SW_VERSION });
      }
    })()
  );
});

// ------------------------------------------------------------------------------
// 3. Fetch Event: Intelligent multi-tier caching & Offline POST Queue
// ------------------------------------------------------------------------------
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Ignore unsupported protocols (chrome-extension, blob, data, etc.)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return;
  }

  // Intercept POST comments when offline to queue for background sync
  if (request.method === 'POST' && url.pathname.includes('/comments')) {
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch (networkError) {
          console.log('[SW] Network unavailable for comment submission. Queuing in IndexedDB...');
          try {
            const clonedReq = request.clone();
            const body = await clonedReq.json();
            const slugMatch = url.pathname.match(/\/blog\/([^/]+)\/comments/);
            const postSlug = slugMatch ? slugMatch[1] : 'general';

            const db = await new Promise((resolve, reject) => {
              const req = indexedDB.open('quader_pwa_db', 1);
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });

            if (db && db.objectStoreNames.contains('pending_comments')) {
              const comment = {
                id: `cmt_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
                postId: postSlug,
                postSlug: postSlug,
                authorName: body.authorName || 'Guest',
                authorEmail: body.authorEmail,
                content: body.content || '',
                createdAt: body.createdAt || new Date().toISOString(),
                status: 'pending',
                offline: true,
              };

              await new Promise((resolve) => {
                const tx = db.transaction(['pending_comments', 'cached_comments'], 'readwrite');
                tx.objectStore('pending_comments').put(comment);
                if (db.objectStoreNames.contains('cached_comments')) {
                  tx.objectStore('cached_comments').put(comment);
                }
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
              });

              if (self.registration && 'sync' in self.registration) {
                await self.registration.sync.register('sync-blog-comments');
              }
            }

            return new Response(
              JSON.stringify({
                success: true,
                offline: true,
                message: 'Comment queued for automatic background sync when connection is restored.',
              }),
              {
                headers: { 'Content-Type': 'application/json' },
                status: 202,
              }
            );
          } catch (storageErr) {
            console.warn('[SW] Failed to save offline comment:', storageErr);
            throw networkError;
          }
        }
      })()
    );
    return;
  }

  // Only intercept GET requests for caching strategies
  if (request.method !== 'GET') {
    return;
  }

  // Workaround for Chrome devtools cache bug
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') {
    return;
  }

  // Bypass Vite development internal websocket, HMR, and source module requests
  if (
    url.pathname.startsWith('/@') ||
    url.pathname.includes('__vite') ||
    url.pathname.includes('hot-update') ||
    url.searchParams.has('import') ||
    url.pathname.endsWith('.tsx') ||
    url.pathname.endsWith('.ts')
  ) {
    return;
  }

  // ----------------------------------------------------------------------------
  // Strategy A: HTML Navigation (SPA App Shell Fallback)
  // ----------------------------------------------------------------------------
  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(
      (async () => {
        try {
          // Attempt network first (do NOT pass RequestInit to a navigate request, as it throws TypeError in WHATWG Fetch)
          const networkResponse = await fetch(request);
          if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
            const cache = await caches.open(CACHE_SHELL);
            cache.put('/index.html', networkResponse.clone()).catch(() => {});
            cache.put('/', networkResponse.clone()).catch(() => {});
            return networkResponse;
          }
        } catch (error) {
          console.debug('[SW] Network navigation offline, serving App Shell:', request.url);
        }

        // Offline Fallback: Return cached App Shell or offline.html
        const cachedShell =
          (await caches.match('/index.html')) ||
          (await caches.match('/')) ||
          (await caches.match(request));

        if (cachedShell) {
          return cachedShell;
        }

        const cachedOffline =
          (await caches.match('/offline.html')) ||
          (await caches.match('/offline.html', { ignoreSearch: true }));
        if (cachedOffline) {
          return cachedOffline;
        }

        return new Response(
          `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Offline | Quader Portfolio</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body { background-color: #020617; color: #f8fafc; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; min-height: 100dvh; padding: 1.5rem; text-align: center; }
    .card { max-width: 440px; width: 100%; background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(255,255,255,0.12); border-radius: 1.25rem; padding: 2.25rem 1.75rem; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.5); }
    .icon { width: 56px; height: 56px; margin: 0 auto 1.25rem auto; color: #38bdf8; display: block; }
    h1 { font-size: 1.5rem; font-weight: 700; margin-bottom: 0.75rem; color: #ffffff; line-height: 1.25; }
    p { font-size: 0.95rem; line-height: 1.6; color: #94a3b8; margin-bottom: 1.75rem; }
    .btn-group { display: flex; gap: 0.75rem; justify-content: center; flex-wrap: wrap; }
    .btn { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0.7rem 1.5rem; border-radius: 0.75rem; font-size: 0.875rem; font-weight: 600; text-decoration: none; cursor: pointer; transition: background-color 0.2s, transform 0.1s; border: none; flex: 1 1 140px; }
    .btn-primary { background: #38bdf8; color: #020617; }
    .btn-primary:hover { background: #7dd3fc; }
    .btn-secondary { background: #1e293b; color: #cbd5e1; border: 1px solid #334155; }
    .btn-secondary:hover { background: #334155; color: #ffffff; }
    .btn:active { transform: scale(0.98); }
  </style>
  <script>
    window.addEventListener('online', function() { window.location.href = '/#/'; });
  </script>
</head>
<body>
  <div class="card" role="main">
    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="1" y1="1" x2="23" y2="23"></line>
      <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"></path>
      <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"></path>
      <path d="M10.71 5.05A16 16 0 0 1 22.58 9"></path>
      <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"></path>
      <path d="M8.53 16.11a6 6 0 0 1 6.95 0"></path>
      <line x1="12" y1="20" x2="12.01" y2="20"></line>
    </svg>
    <h1>You're Offline</h1>
    <p>This page was not cached before going offline. Connect to the internet to load this page, or return to the cached homepage.</p>
    <div class="btn-group">
      <a href="/#/" class="btn btn-primary">Go to Home</a>
      <button type="button" onclick="window.location.reload();" class="btn btn-secondary">Retry</button>
    </div>
  </div>
</body>
</html>`,
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      })()
    );
    return;
  }

  // ----------------------------------------------------------------------------
  // Strategy B: JavaScript Chunks, CSS, and Build Assets (Verified MIME Caching)
  // ----------------------------------------------------------------------------
  const isStaticAsset =
    request.destination === 'script' ||
    request.destination === 'style' ||
    request.destination === 'worker' ||
    url.pathname.includes('/assets/') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.wasm') ||
    url.hostname.includes('cdn.tailwindcss.com');

  if (isStaticAsset) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_ASSETS);

        // 1. Check direct cache match (ensure it is not a mistakenly cached HTML fallback)
        const cachedResponse = await cache.match(request);
        if (cachedResponse) {
          const cachedType = cachedResponse.headers.get('content-type') || '';
          if (cachedType.includes('text/html')) {
            await cache.delete(request).catch(() => {});
          }
        }

        const validCached =
          cachedResponse && !(cachedResponse.headers.get('content-type') || '').includes('text/html')
            ? cachedResponse
            : null;

        // 2. Fetch fresh version from network in parallel
        const fetchPromise = fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.ok) {
              const contentType = networkResponse.headers.get('content-type') || '';
              // Never cache HTML 404 fallback pages as JS/CSS assets
              if (!contentType.includes('text/html')) {
                cache.put(request, networkResponse.clone()).catch(() => {});
              }
            }
            return networkResponse;
          })
          .catch(async (fetchErr) => {
            if (validCached) {
              return validCached;
            }
            const looseMatch = await cache.match(request, { ignoreSearch: true });
            if (looseMatch && !(looseMatch.headers.get('content-type') || '').includes('text/html')) {
              return looseMatch;
            }
            throw fetchErr;
          });

        return validCached || fetchPromise;
      })()
    );
    return;
  }

  // ----------------------------------------------------------------------------
  // Strategy C: Images and Media (Network-First for Brand Icons, Cache-First for Content Images)
  // ----------------------------------------------------------------------------
  const isImage =
    request.destination === 'image' ||
    /\.(png|jpg|jpeg|svg|webp|gif|ico|avif)(\?.*)?$/i.test(url.pathname) ||
    url.hostname.includes('postimg.cc') ||
    url.hostname.includes('img.youtube.com') ||
    url.hostname.includes('images.unsplash.com');

  if (isImage) {
    const isBrandIcon =
      url.pathname.includes('icon-') ||
      url.pathname.includes('logo.svg') ||
      url.pathname.includes('apple-touch-icon') ||
      url.pathname.includes('favicon');

    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_IMAGES);

        // Always fetch brand/notification icons network-first so logo updates appear immediately
        if (isBrandIcon) {
          try {
            const freshIcon = await fetch(new Request(request, { cache: 'reload' }));
            if (freshIcon && freshIcon.ok) {
              cache.put(request, freshIcon.clone()).catch(() => {});
              return freshIcon;
            }
          } catch (e) {}
          const cachedIcon =
            (await cache.match(request)) ||
            (await cache.match(request, { ignoreSearch: true })) ||
            (await caches.match(request, { ignoreSearch: true }));
          if (cachedIcon) return cachedIcon;
        }

        const cachedResponse = await cache.match(request);
        if (cachedResponse) {
          return cachedResponse;
        }

        try {
          const networkResponse = await fetch(request);
          if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
            cache.put(request, networkResponse.clone()).catch(() => {});
          }
          return networkResponse;
        } catch (error) {
          const looseMatch = await cache.match(request, { ignoreSearch: true });
          if (looseMatch) return looseMatch;
          throw error;
        }
      })()
    );
    return;
  }

  // ----------------------------------------------------------------------------
  // Strategy D: Web Fonts (Cache-First)
  // ----------------------------------------------------------------------------
  const isFont =
    request.destination === 'font' ||
    url.hostname.includes('fonts.gstatic.com') ||
    /\.(woff|woff2|ttf|otf|eot)(\?.*)?$/i.test(url.pathname);

  if (isFont) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_FONTS);
        const cachedResponse = await cache.match(request);

        if (cachedResponse) {
          return cachedResponse;
        }

        try {
          const networkResponse = await fetch(request);
          if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
            cache.put(request, networkResponse.clone()).catch(() => {});
          }
          return networkResponse;
        } catch (error) {
          const looseMatch = await cache.match(request, { ignoreSearch: true });
          if (looseMatch) return looseMatch;
          throw error;
        }
      })()
    );
    return;
  }

  // ----------------------------------------------------------------------------
  // Strategy E: Public API Responses (Network-First with Cache Fallback)
  // ----------------------------------------------------------------------------
  if (url.hostname.includes('api.quader864.ir')) {
    const isSensitiveAuth =
      url.pathname.includes('/auth/') ||
      url.pathname.includes('/verify') ||
      url.pathname.includes('/me/') ||
      url.pathname.includes('/password-reset');

    // Never cache private authentication requests
    if (isSensitiveAuth) {
      return;
    }

    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            const cache = await caches.open(CACHE_API);
            cache.put(request, networkResponse.clone()).catch(() => {});
          }
          return networkResponse;
        } catch (error) {
          // Serve cached API response when offline
          const cachedResponse = await caches.match(request);
          if (cachedResponse) {
            return cachedResponse;
          }
          throw error;
        }
      })()
    );
    return;
  }

  // ----------------------------------------------------------------------------
  // Strategy F: General Default (Network with Cache Fallback & Auto-Cache)
  // ----------------------------------------------------------------------------
  event.respondWith(
    (async () => {
      try {
        const response = await fetch(request);
        if (response && response.status === 200 && response.type === 'basic') {
          const cache = await caches.open(CACHE_ASSETS);
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      } catch (error) {
        const cachedResponse = await caches.match(request);
        if (cachedResponse) {
          return cachedResponse;
        }
        throw error;
      }
    })()
  );
});

// ------------------------------------------------------------------------------
// 4. Message Event: Client coordination, precaching & responsiveness checks
// ------------------------------------------------------------------------------
self.addEventListener('message', (event) => {
  if (!event.data) return;

  // Responsiveness health check
  if (event.data.type === 'PING') {
    if (event.source && 'postMessage' in event.source) {
      event.source.postMessage({ type: 'PONG', version: SW_VERSION, timestamp: Date.now() });
    }
  }

  // Immediate update trigger
  if (event.data.type === 'SKIP_WAITING') {
    console.log('[SW] SKIP_WAITING received');
    self.skipWaiting();
  }

  // Trigger immediate comment sync from client message
  if (event.data.type === 'SYNC_COMMENTS') {
    console.log('[SW] Received SYNC_COMMENTS message from client');
    event.waitUntil(processBackgroundCommentSync());
  }

  // Precache dynamic chunk URLs sent from the client
  if (event.data.type === 'PRECACHE_URLS' && Array.isArray(event.data.urls)) {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(CACHE_ASSETS);
        await Promise.allSettled(
          event.data.urls.map(async (u) => {
            try {
              const res = await fetch(u);
              if (res && (res.ok || res.type === 'opaque')) {
                await cache.put(u, res);
              }
            } catch (e) {
              console.debug('[SW] Could not precache URL:', u);
            }
          })
        );
      })()
    );
  }

  // Show rich notification directly from worker
  if (event.data.type === 'SHOW_NOTIFICATION') {
    const { title, options = {} } = event.data;
    const finalOptions = {
      ...options,
      icon: '/icon-192.png?v=5.1',
      badge: '/icon-192.png?v=5.1',
      image: options.image ? '/icon-512.png?v=5.1' : undefined,
    };
    event.waitUntil(self.registration.showNotification(title, finalOptions));
  }

  // Schedule notification even when app/tab is closed
  if (event.data.type === 'SCHEDULE_NOTIFICATION') {
    const { title, options = {}, delayMs = 5000 } = event.data;
    const finalOptions = {
      ...options,
      icon: '/icon-192.png?v=5.1',
      badge: '/icon-192.png?v=5.1',
      image: options.image ? '/icon-512.png?v=5.1' : undefined,
    };
    event.waitUntil(
      new Promise((resolve) => {
        setTimeout(async () => {
          try {
            await self.registration.showNotification(title, finalOptions);
          } catch (err) {
            console.warn('[SW] Scheduled notification error:', err);
          }
          resolve();
        }, delayMs);
      })
    );
  }

  // Trigger 6-hour background version check on demand
  if (event.data.type === 'RUN_BACKGROUND_VERSION_CHECK') {
    event.waitUntil(runBackgroundVersionCheck());
  }
});

// ------------------------------------------------------------------------------
// 5. Web Push Notification Event (New Posts & Admin Announcements)
// ------------------------------------------------------------------------------
function getFrontendOrigin() {
  try {
    const originUrl = new URL(self.location.origin);
    if (originUrl.hostname.toLowerCase() === 'api.quader864.ir') {
      return 'https://quader864.ir';
    }
    return self.location.origin;
  } catch (e) {
    return 'https://quader864.ir';
  }
}

function normalizeNotificationUrl(rawDestination, extraData) {
  const frontendOrigin = getFrontendOrigin();
  const fallbackSlug =
    extraData && typeof (extraData.postSlug || extraData.slug) === 'string'
      ? (extraData.postSlug || extraData.slug).trim().replace(/^\/+/, '')
      : '';
  const fallbackPath = fallbackSlug ? `/#/blog/${fallbackSlug}` : '/#/';

  const trimmed = typeof rawDestination === 'string' ? rawDestination.trim() : '';
  if (!trimmed) {
    return new URL(fallbackPath, frontendOrigin);
  }

  try {
    let resolved = new URL(trimmed, frontendOrigin);
    const hostname = resolved.hostname.toLowerCase();

    // Never redirect notification clicks to the backend API host (api.quader864.ir).
    // Rewrite api.quader864.ir URLs to the frontend origin and map /api/blog/:slug -> /blog/:slug.
    if (hostname === 'api.quader864.ir') {
      let rewrittenPath = resolved.pathname || '/';
      if (/^\/api\/blog\//i.test(rewrittenPath)) {
        rewrittenPath = rewrittenPath.replace(/^\/api/i, '');
      }
      if ((rewrittenPath === '/' || /^\/api(?:\/|$)/i.test(rewrittenPath)) && fallbackSlug && !resolved.hash) {
        return new URL(`/#/blog/${fallbackSlug}`, frontendOrigin);
      }
      resolved = new URL(`${rewrittenPath}${resolved.search}${resolved.hash}`, frontendOrigin);
    }

    const resolvedHost = resolved.hostname.toLowerCase();
    const frontendHost = new URL(frontendOrigin).hostname.toLowerCase();
    const isMainFrontendHost =
      resolved.origin === frontendOrigin ||
      resolvedHost === frontendHost ||
      resolvedHost === 'quader864.ir' ||
      resolvedHost === 'www.quader864.ir';

    const isTrustedQuaderDomain =
      resolved.protocol === 'https:' &&
      resolvedHost !== 'api.quader864.ir' &&
      (resolvedHost === 'quader864.ir' || resolvedHost.endsWith('.quader864.ir'));

    if (!isMainFrontendHost && !isTrustedQuaderDomain) {
      console.warn('[SW Notification] Untrusted external destination blocked:', trimmed);
      return new URL(fallbackPath, frontendOrigin);
    }

    const hasStaticAssetExt = /\.(?:html|css|js|mjs|json|xml|txt|png|jpe?g|webp|avif|svg|ico|woff2?|pdf)$/i.test(
      resolved.pathname
    );

    // If pointing to a client-side route on this HashRouter SPA without a hash, route via /#/
    if (
      isMainFrontendHost &&
      resolved.pathname &&
      resolved.pathname !== '/' &&
      resolved.pathname !== '/index.html' &&
      !resolved.hash &&
      !hasStaticAssetExt
    ) {
      return new URL(`/#${resolved.pathname}${resolved.search}`, resolved.origin);
    }

    return resolved;
  } catch (err) {
    return new URL(fallbackPath, frontendOrigin);
  }
}

self.addEventListener('push', (event) => {
  console.log('[SW Push] Push event received from Web Push server');

  // Safe default fallback payload
  let title = 'New Notification | Quader Portfolio';
  let body = 'Tap to view the latest update on Quader Portfolio.';
  let icon = '/icon-192.png?v=5.1';
  let badge = '/icon-192.png?v=5.1';
  let image;
  let tag = 'quader-push-notification';
  let targetUrl = '/#/blog';
  let extraData = {};
  let actions = [
    { action: 'open-target', title: 'View' },
    { action: 'open-app', title: 'Open Site' },
  ];

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        const nested = parsed.data && typeof parsed.data === 'object' ? parsed.data : {};
        const postSlug = parsed.postSlug || parsed.slug || nested.postSlug || nested.slug;

        title = parsed.title || parsed.postTitle || title;
        body = parsed.body || parsed.excerpt || parsed.summary || parsed.content || body;
        icon = parsed.icon || icon;
        badge = parsed.badge || badge;

        // Only attach optional image when provided by backend/payload
        const rawImage = parsed.image || parsed.imageUrl || parsed.coverImageUrl || nested.image;
        if (typeof rawImage === 'string' && rawImage.trim()) {
          image = rawImage.trim();
        }

        tag =
          parsed.tag ||
          nested.tag ||
          (postSlug ? `quader-post-${postSlug}` : tag);

        const rawUrl = parsed.url || nested.url || parsed.postUrl || nested.postUrl || parsed.link || nested.link;
        if (typeof rawUrl === 'string' && rawUrl.trim()) {
          targetUrl = normalizeNotificationUrl(rawUrl.trim(), { postSlug }).href;
        } else if (postSlug) {
          targetUrl = `/#/blog/${postSlug}`;
        }

        if (Array.isArray(parsed.actions)) {
          actions = parsed.actions;
        }

        extraData = {
          ...nested,
          postSlug,
          postId: parsed.postId || parsed.id || nested.postId,
        };
      }
    } catch (parseError) {
      // Plain text payload fallback
      try {
        const rawText = event.data.text();
        if (rawText && rawText.trim()) {
          body = rawText.trim();
        }
      } catch (e) {
        // Keep safe defaults
      }
    }
  }

  const notificationOptions = {
    body,
    icon,
    badge,
    vibrate: [200, 100, 200],
    requireInteraction: true,
    tag,
    renotify: true,
    data: {
      ...extraData,
      url: targetUrl,
      timestamp: Date.now(),
    },
    actions,
  };

  if (image) {
    notificationOptions.image = image;
  }

  event.waitUntil(self.registration.showNotification(title, notificationOptions));
});

// ------------------------------------------------------------------------------
// 6. Notification Click & Safe Destination Navigation
// ------------------------------------------------------------------------------
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const action = event.action;
  const data = event.notification.data || {};
  let rawDestination = data.url || '/#/';

  if (action === 'open-app') {
    rawDestination = '/#/';
  } else if (
    action === 'read-post' ||
    action === 'open-target' ||
    action === 'view' ||
    action === 'view-post' ||
    action === 'open-post' ||
    action === 'open' ||
    !action
  ) {
    rawDestination = data.url || (data.postSlug ? `/#/blog/${data.postSlug}` : '/#/blog');
  } else if (action === 'open-blog') {
    rawDestination = '/#/blog';
  } else if (action === 'update' || data.action === 'update') {
    self.skipWaiting();
    rawDestination = '/#/';
  }

  const resolvedUrl = normalizeNotificationUrl(rawDestination, data);
  const targetHref = resolvedUrl.href;
  const isSameOrigin = resolvedUrl.origin === self.location.origin;

  event.waitUntil(
    (async () => {
      if (isSameOrigin) {
        const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of allClients) {
          try {
            const clientUrl = new URL(client.url);
            if (clientUrl.origin === self.location.origin) {
              if ('focus' in client) {
                await client.focus();
              }
              const clientPath = clientUrl.pathname === '/index.html' ? '/' : clientUrl.pathname;
              const targetPath = resolvedUrl.pathname === '/index.html' ? '/' : resolvedUrl.pathname;
              if (resolvedUrl.hash && clientPath === targetPath) {
                client.postMessage({ type: 'NAVIGATE_TO', url: targetHref, hash: resolvedUrl.hash });
              } else if ('navigate' in client) {
                await client.navigate(targetHref);
              }
              return;
            }
          } catch (e) {
            // Continue checking remaining clients
          }
        }
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(targetHref);
      }
    })()
  );
});

// ------------------------------------------------------------------------------
// 7. Background Sync Event & Comment Synchronization Engine
// ------------------------------------------------------------------------------

/**
 * Direct IndexedDB background sync worker for pending blog comments
 */
async function processBackgroundCommentSync() {
  console.log('[SW Background Sync] Processing pending blog comments queue...');
  try {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('quader_pwa_db', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    if (!db.objectStoreNames.contains('pending_comments')) {
      console.log('[SW Background Sync] No pending_comments store initialized.');
      return;
    }

    const pendingComments = await new Promise((resolve) => {
      const tx = db.transaction('pending_comments', 'readonly');
      const store = tx.objectStore('pending_comments');
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });

    if (!pendingComments || pendingComments.length === 0) {
      console.log('[SW Background Sync] Queue empty: no pending comments.');
      return;
    }

    console.log(`[SW Background Sync] Synchronizing ${pendingComments.length} comments...`);

    for (const comment of pendingComments) {
      try {
        const response = await fetch(`https://api.quader864.ir/api/blog/${comment.postSlug}/comments`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          mode: 'cors',
          credentials: 'include',
          body: JSON.stringify({
            authorName: comment.authorName,
            authorEmail: comment.authorEmail,
            content: comment.content,
            createdAt: comment.createdAt,
          }),
        });

        // 200/201 or 404/501 (mock/fallback) treated as synced locally
        const isSuccess = response.ok || response.status === 404 || response.status === 501;

        if (isSuccess) {
          // Remove from pending_comments and update cached_comments
          await new Promise((resolve) => {
            const tx = db.transaction(['pending_comments', 'cached_comments'], 'readwrite');
            tx.objectStore('pending_comments').delete(comment.id);
            if (db.objectStoreNames.contains('cached_comments')) {
              const updated = { ...comment, status: 'synced', offline: false };
              tx.objectStore('cached_comments').put(updated);
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          });

          // Notify active window clients
          const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
          for (const client of clients) {
            client.postMessage({
              type: 'COMMENT_SYNCED',
              commentId: comment.id,
              postSlug: comment.postSlug,
            });
          }

          // Show background completion notification
          try {
            await self.registration.showNotification('💬 Blog Comment Published!', {
              body: `Your comment on "${comment.postSlug}" was synced in the background.`,
              icon: '/icon-192.png?v=5.1',
              badge: '/icon-192.png?v=5.1',
              tag: `comment-synced-${comment.id}`,
              data: { url: `/#/blog/${comment.postSlug}` },
            });
          } catch (notifErr) {
            console.debug('[SW] Notification error:', notifErr);
          }
        }
      } catch (postErr) {
        console.warn(`[SW Background Sync] Network error syncing comment ${comment.id}. Will retry.`, postErr);
        // Rethrow so the browser SyncManager automatically schedules another background sync attempt
        throw postErr;
      }
    }

    // Broadcast completion to all tabs
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of allClients) {
      client.postMessage({ type: 'BACKGROUND_SYNC_COMPLETE', timestamp: Date.now() });
    }
  } catch (err) {
    console.warn('[SW Background Sync] Sync process caught error:', err);
    throw err;
  }
}

self.addEventListener('sync', (event) => {
  console.log(`[SW] Background sync event received: tag="${event.tag}"`);

  if (event.tag === 'sync-blog-comments' || event.tag === 'sync-comments') {
    event.waitUntil(processBackgroundCommentSync());
  } else if (event.tag === 'online-reconnect-sync' || event.tag === 'check-new-posts') {
    event.waitUntil(
      self.registration.showNotification('🌐 Back Online: Check Out New Posts!', {
        body: 'You are reconnected to the internet. Explore new quantitative insights and blog posts on Quader Systems.',
        icon: '/icon-192.png?v=5.1',
        badge: '/icon-192.png?v=5.1',
        image: '/icon-512.png?v=5.1',
        vibrate: [200, 100, 200, 100, 200],
        requireInteraction: true,
        tag: 'reconnected-notification',
        renotify: true,
        data: { url: '/#/blog' },
        actions: [
          { action: 'open-blog', title: 'Check Out Posts' },
          { action: 'open-app', title: 'Open App' },
          { action: 'play-audio', title: 'Play Audio' }
        ]
      })
    );
  }
});

// ------------------------------------------------------------------------------
// 8. Background Version & Status Checking Engine (Runs in Background even when App is closed)
// ------------------------------------------------------------------------------
async function runBackgroundVersionCheck() {
  console.log('[SW] Running 6-hour background status check...');

  if (typeof navigator !== 'undefined' && 'onLine' in navigator && !navigator.onLine) {
    try {
      await self.registration.showNotification('Quader Portfolio', {
        body: 'waiting for network',
        icon: '/icon-192.png?v=5.1',
        badge: '/icon-192.png?v=5.1',
        tag: 'sw-update-status',
        renotify: true,
      });
    } catch (e) {
      console.debug('[SW] Notification dispatch error:', e);
    }
    return;
  }

  try {
    const checkUrl = `/index.html?sw_periodic_check=${Date.now()}`;
    const response = await fetch(checkUrl, { cache: 'no-store' });

    if (!response || !response.ok) {
      await self.registration.showNotification('Quader Portfolio', {
        body: 'waiting for network',
        icon: '/icon-192.png?v=5.1',
        badge: '/icon-192.png?v=5.1',
        tag: 'sw-update-status',
        renotify: true,
      });
      return;
    }

    const reg = self.registration;
    if (reg.waiting || reg.installing) {
      await self.registration.showNotification('Quader Portfolio', {
        body: 'needs to be updated press to update',
        icon: '/icon-192.png?v=5.1',
        badge: '/icon-192.png?v=5.1',
        tag: 'sw-update-status',
        renotify: true,
        data: { action: 'update', url: '/#/' },
        actions: [
          { action: 'update', title: 'Press to update' }
        ]
      });
    } else {
      await self.registration.showNotification('Quader Portfolio', {
        body: 'the app is updated',
        icon: '/icon-192.png?v=5.1',
        badge: '/icon-192.png?v=5.1',
        tag: 'sw-update-status',
        renotify: true,
      });
    }
  } catch (err) {
    try {
      await self.registration.showNotification('Quader Portfolio', {
        body: 'waiting for network',
        icon: '/icon-192.png?v=5.1',
        badge: '/icon-192.png?v=5.1',
        tag: 'sw-update-status',
        renotify: true,
      });
    } catch (e) {
      console.debug('[SW] Notification error:', e);
    }
  }
}

self.addEventListener('periodicsync', (event) => {
  console.log(`[SW] Periodic background sync event fired: tag="${event.tag}"`);

  if (
    event.tag === 'periodic-version-check' ||
    event.tag === 'check-app-updates' ||
    event.tag === 'check-new-posts'
  ) {
    event.waitUntil(runBackgroundVersionCheck());
  }
});

