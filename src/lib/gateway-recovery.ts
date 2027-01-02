/**
 * Drops the installed PWA's service worker and its caches, then forces a real
 * network navigation so Cloudflare Access can re-challenge the user.
 *
 * Without this, workbox's navigateFallback ('index.html') serves the cached app
 * shell on every navigation, so the edge challenge is never shown and login
 * keeps failing with the PocketBase SDK's generic "Something went wrong.".
 */
export async function clearPwaAndReload(): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && navigator.serviceWorker?.getRegistrations) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    }
    if (typeof caches !== 'undefined') {
      const cacheKeys = await caches.keys();
      await Promise.all(cacheKeys.map((key) => caches.delete(key)));
    }
  } catch {
    // Best-effort cleanup: the hard navigation below still forces a network load.
  }

  if (typeof window !== 'undefined' && window.location) {
    // A fresh query string prevents the browser/workbox from reusing a cached shell.
    window.location.href = `/?_gateway_recovery=${Date.now()}`;
  }
}
