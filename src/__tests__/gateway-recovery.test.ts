import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPwaAndReload } from '../lib/gateway-recovery';

const originalLocation = window.location;

describe('clearPwaAndReload', () => {
  const unregister = vi.fn().mockResolvedValue(true);
  const deleteCache = vi.fn().mockResolvedValue(true);

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: 'https://task.dardari.uk/' },
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistrations: vi.fn().mockResolvedValue([{ unregister }, { unregister }]),
      },
    });
    vi.stubGlobal('caches', {
      keys: vi.fn().mockResolvedValue(['workbox-precache', 'runtime']),
      delete: deleteCache,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('unregisters every service worker, deletes every cache, and hard-navigates with a cache-busting param', async () => {
    await clearPwaAndReload();

    expect(navigator.serviceWorker.getRegistrations).toHaveBeenCalledTimes(1);
    expect(unregister).toHaveBeenCalledTimes(2);
    expect(caches.keys).toHaveBeenCalledTimes(1);
    expect(deleteCache).toHaveBeenCalledWith('workbox-precache');
    expect(deleteCache).toHaveBeenCalledWith('runtime');
    expect(window.location.href).toMatch(/^\/\?_gateway_recovery=\d+$/);
  });

  it('swallows service worker errors and still navigates', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistrations: vi.fn().mockRejectedValue(new Error('getRegistrations failed')),
      },
    });

    await expect(clearPwaAndReload()).resolves.toBeUndefined();
    expect(window.location.href).toMatch(/^\/\?_gateway_recovery=\d+$/);
  });

  it('swallows cache storage errors and still navigates', async () => {
    vi.stubGlobal('caches', {
      keys: vi.fn().mockRejectedValue(new Error('caches unavailable')),
      delete: deleteCache,
    });

    await expect(clearPwaAndReload()).resolves.toBeUndefined();
    expect(unregister).toHaveBeenCalledTimes(2);
    expect(window.location.href).toMatch(/^\/\?_gateway_recovery=\d+$/);
  });
});
