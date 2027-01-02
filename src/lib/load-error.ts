/**
 * Classifies a failed data load so the UI can tell the user what actually
 * happened instead of showing an empty (or raw backend) state:
 *   offline   — no network / server unreachable (PocketBase reports status 0)
 *   auth      — the session is no longer valid (401): sign in again
 *   forbidden — signed in but not allowed (403, e.g. blocked/pending member)
 *   server    — backend failure (5xx)
 *   unknown   — anything else
 */
export type LoadErrorKind = 'offline' | 'auth' | 'forbidden' | 'server' | 'unknown';

export function classifyLoadError(error: unknown, online: boolean = typeof navigator === 'undefined' ? true : navigator.onLine): LoadErrorKind {
  if (!online) return 'offline';
  const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
  if (status === 0 || error instanceof TypeError) return 'offline';
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (typeof status === 'number' && status >= 500) return 'server';
  return 'unknown';
}

/**
 * PocketBase's JS SDK only throws for HTTP >= 400 and builds ClientResponseError
 * from the parsed JSON body. When Cloudflare Access expires its edge session, the
 * login POST is answered by the edge (challenge/redirect HTML) instead of our
 * origin; the SDK can't read a PocketBase message and falls back to the literal
 * "Something went wrong." (status 200/302, or a missing status on a non-JSON body).
 *
 * The primary real-world trigger is a same-origin fetch() that is redirected by
 * the Access edge to https://dardari.cloudflareaccess.com/cdn-cgi/access/login/...
 * without CORS headers. Per the fetch spec, the browser refuses to follow that
 * redirect and rejects with a generic TypeError('Failed to fetch'), which the SDK
 * wraps as status 0 + "Something went wrong." + originalError TypeError — the
 * exact same JS shape as a genuine offline failure. The only client-side signal
 * separating them is navigator.onLine: false means real connectivity loss, while
 * true means we are online and this is a blocked Access redirect.
 *
 * Scope this narrowly so real PocketBase auth errors (400, 401, 403, 429, 5xx)
 * and genuine offline requests keep their existing handling.
 */
const POCKETBASE_AUTH_ERROR_STATUSES = new Set([400, 401, 403, 429]);
const POCKETBASE_SDK_GENERIC_FALLBACK = 'something went wrong';

export function isGatewayInterceptedError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || error instanceof TypeError) return false;
  // Genuine offline: keep safe-default behavior and never offer gateway recovery.
  // When navigator is undefined (SSR / test), connectivity cannot be checked, so
  // fall through rather than suppressing a harmless recovery action.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  const { status, message, originalError } = error as {
    status?: unknown;
    message?: unknown;
    originalError?: unknown;
  };
  if (typeof status === 'number') {
    if (POCKETBASE_AUTH_ERROR_STATUSES.has(status)) return false;
    if (status >= 500 && status <= 599) return false;
    // A 2xx/3xx status on a thrown error cannot be a PocketBase error response
    // (the SDK throws only for >= 400): the gateway intercepted the request.
    if (status > 0 && status < 400) return true;
  }

  // While online (or when navigator.onLine is unavailable), a status 0 /
  // TypeError fetch failure is the CORS-blocked Access-redirect signature.
  // Offering "Refresh & retry" is harmless even if misclassified, whereas
  // excluding it reintroduces the expired-session regression.
  if (status === 0 || originalError instanceof TypeError) return true;

  const normalized = typeof message === 'string'
    ? message.trim().toLowerCase().replace(/\.$/, '')
    : '';
  if (normalized === POCKETBASE_SDK_GENERIC_FALLBACK) return true;
  if (!normalized) return false;
  // Access/Cloudflare challenge pages surface as HTML rather than PocketBase JSON.
  return /<(!doctype|html|head|body)\b|\bcf-challenge\b|\bcloudflare\b/.test(normalized);
}
