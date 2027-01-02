import { ClientResponseError } from 'pocketbase';
import { describe, expect, it, vi } from 'vitest';
import { classifyLoadError, isGatewayInterceptedError } from '../lib/load-error';

function withNavigatorOnLine<T>(onLine: boolean, run: () => T): T {
  const originalOnLine = navigator.onLine;
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: onLine });
  try {
    return run();
  } finally {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnLine });
  }
}

describe('classifyLoadError', () => {
  it('distinguishes offline, auth, forbidden, server and unknown failures', () => {
    expect(classifyLoadError({ status: 0 })).toBe('offline');
    expect(classifyLoadError(new TypeError('Failed to fetch'))).toBe('offline');
    expect(classifyLoadError({ status: 500 }, false)).toBe('offline');
    expect(classifyLoadError({ status: 401 })).toBe('auth');
    expect(classifyLoadError({ status: 403 })).toBe('forbidden');
    expect(classifyLoadError({ status: 502 })).toBe('server');
    expect(classifyLoadError({ status: 400 })).toBe('unknown');
    expect(classifyLoadError('boom')).toBe('unknown');
  });
});

describe('isGatewayInterceptedError', () => {
  it('returns false for real PocketBase auth responses', () => {
    expect(isGatewayInterceptedError(Object.assign(new Error('Failed to authenticate.'), { status: 400 }))).toBe(false);
    expect(isGatewayInterceptedError(Object.assign(new Error('rate limited'), { status: 429 }))).toBe(false);
    expect(isGatewayInterceptedError(Object.assign(new Error('The request requires valid user authorization record.'), { status: 401 }))).toBe(false);
    expect(isGatewayInterceptedError(Object.assign(new Error('Forbidden'), { status: 403 }))).toBe(false);
    expect(isGatewayInterceptedError(Object.assign(new Error('Internal server error'), { status: 503 }))).toBe(false);
  });

  it('returns true for SDK generic fallback with 200/302 or missing status', () => {
    expect(isGatewayInterceptedError(Object.assign(new Error('Something went wrong.'), { status: 200 }))).toBe(true);
    expect(isGatewayInterceptedError(Object.assign(new Error('Something went wrong.'), { status: 302 }))).toBe(true);
    expect(isGatewayInterceptedError(new Error('Something went wrong.'))).toBe(true);
  });

  it('returns false for genuine offline failed fetches (status 0 + TypeError) when navigator.onLine is false', () => {
    withNavigatorOnLine(false, () => {
      const sdkError = new ClientResponseError(new TypeError('Failed to fetch'));
      expect(sdkError.status).toBe(0);
      expect(sdkError.message).toBe('Something went wrong.');
      expect(sdkError.originalError).toBeInstanceOf(TypeError);
      expect(isGatewayInterceptedError(sdkError)).toBe(false);

      expect(isGatewayInterceptedError({
        status: 0,
        message: 'Something went wrong.',
        originalError: new TypeError('Failed to fetch'),
      })).toBe(false);
      expect(isGatewayInterceptedError(Object.assign(new Error('Something went wrong.'), { status: 0 }))).toBe(false);
    });
  });

  it('returns true for CORS-blocked Cloudflare Access redirect (status 0 + TypeError) while online', () => {
    withNavigatorOnLine(true, () => {
      // Same-origin fetch() -> 302 to dardari.cloudflareaccess.com with no CORS
      // headers rejects with TypeError('Failed to fetch'); the PocketBase SDK
      // wraps that as status 0 / "Something went wrong." / originalError TypeError.
      const sdkError = new ClientResponseError(new TypeError('Failed to fetch'));
      expect(sdkError.status).toBe(0);
      expect(sdkError.message).toBe('Something went wrong.');
      expect(sdkError.originalError).toBeInstanceOf(TypeError);
      expect(isGatewayInterceptedError(sdkError)).toBe(true);

      expect(isGatewayInterceptedError({
        status: 0,
        message: 'Something went wrong.',
        originalError: new TypeError('Failed to fetch'),
      })).toBe(true);
      expect(isGatewayInterceptedError(Object.assign(new Error('Something went wrong.'), { status: 0 }))).toBe(true);
    });
  });

  it('returns true for status 0 + TypeError when navigator is unavailable (SSR/test)', () => {
    vi.stubGlobal('navigator', undefined);
    try {
      const sdkError = new ClientResponseError(new TypeError('Failed to fetch'));
      expect(isGatewayInterceptedError(sdkError)).toBe(true);
      expect(isGatewayInterceptedError({
        status: 0,
        message: 'Something went wrong.',
        originalError: new TypeError('Failed to fetch'),
      })).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('returns false when the browser is offline', () => {
    const originalOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      expect(isGatewayInterceptedError(Object.assign(new Error('Something went wrong.'), { status: 200 }))).toBe(false);
      expect(isGatewayInterceptedError(new Error('Something went wrong.'))).toBe(false);
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnLine });
    }
  });

  it('returns false for offline/aborted failures and unrelated errors', () => {
    expect(isGatewayInterceptedError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isGatewayInterceptedError(Object.assign(new Error('The request was aborted'), { isAbort: true }))).toBe(false);
    expect(isGatewayInterceptedError(null)).toBe(false);
  });
});
