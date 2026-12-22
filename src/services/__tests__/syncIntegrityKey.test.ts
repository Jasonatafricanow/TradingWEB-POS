import * as SecureStore from 'expo-secure-store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSyncHmacKey } from '../syncIntegrityKey';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('fetch', vi.fn());
});

describe('syncIntegrityKey CSPRNG and SecureStore handling', () => {
  it('generates and persists a 256-bit hex key using Web Crypto and reuses it', async () => {
    const first = await getSyncHmacKey();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('twpos.sync-hmac.v1', first);

    const second = await getSyncHmacKey();
    expect(second).toBe(first);
  });

  it('falls back to Expo native uuidv4 CSPRNG when globalThis.crypto is unavailable', async () => {
    vi.stubGlobal('crypto', undefined);
    vi.stubGlobal('expo', {
      uuidv4: vi
        .fn()
        .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
        .mockReturnValueOnce('22222222-2222-4222-8222-222222222222')
        .mockReturnValueOnce('33333333-3333-4333-8333-333333333333'),
    });

    const key = await getSyncHmacKey();
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('twpos.sync-hmac.v1', key);
  });

  it('fails closed (returns null) when no CSPRNG is available or SecureStore rejects', async () => {
    vi.stubGlobal('crypto', undefined);
    vi.stubGlobal('expo', undefined);
    await expect(getSyncHmacKey()).resolves.toBeNull();

    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn());
    vi.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('Keystore locked'));
    await expect(getSyncHmacKey()).resolves.toBeNull();
  });
});
