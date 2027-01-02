import { ClientResponseError } from 'pocketbase';
import { describe, expect, it } from 'vitest';
import { classifyLoadError, isGatewayInterceptedError } from '../lib/load-error';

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

  it('returns false for genuine failed fetches wrapped in ClientResponseError (status 0)', () => {
    const sdkError = new ClientResponseError(new TypeError('Failed to fetch'));
    expect(sdkError.status).toBe(0);
    expect(sdkError.message).toBe('Something went wrong.');
    expect(isGatewayInterceptedError(sdkError)).toBe(false);

    expect(isGatewayInterceptedError({
      status: 0,
      message: 'Something went wrong.',
      originalError: new TypeError('Failed to fetch'),
    })).toBe(false);
    expect(isGatewayInterceptedError(Object.assign(new Error('Something went wrong.'), { status: 0 }))).toBe(false);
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
