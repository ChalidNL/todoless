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
      await Promise.all(
        registrations.map((registration) =>
          Promise.resolve().then(() => registration.unregister()),
        ),
      );
    }
  } catch {
    // Best-effort: a failing service worker must not block cache deletion or reload.
  }

  try {
    if (typeof caches !== 'undefined') {
      const cacheKeys = await caches.keys();
      await Promise.all(
        cacheKeys.map((key) => Promise.resolve().then(() => caches.delete(key))),
      );
    }
  } catch {
    // Best-effort: a failing cache deletion must not block the hard navigation.
  }

  try {
    if (typeof window !== 'undefined' && window.location) {
      // A fresh query string prevents the browser/workbox from reusing a cached shell.
      window.location.href = `/?_gateway_recovery=${Date.now()}`;
    }
  } catch {
    // Even a restricted navigation context must not leave an unhandled rejection.
  }
}
