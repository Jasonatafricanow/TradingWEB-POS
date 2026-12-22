import * as SecureStore from 'expo-secure-store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Staff } from '@/api/types';
import { useAuth } from '@/stores/auth';

const staff: Staff = {
  id: 'staff-token-test',
  name: 'Cashier',
  role: 'staff',
  pin: '1234',
};

describe('auth token SecureStore persistence failure surfacing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuth.setState({
      token: null,
      tokenLoaded: true,
      tokenPersistError: null,
      account: null,
      staffList: [],
      currentStaff: null,
      locked: true,
      pinLockouts: {},
    });
  });

  it('surfaces SecureStore.setItemAsync failure via console.warn and tokenPersistError without breaking signIn', async () => {
    vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('Keystore locked'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    useAuth.getState().signIn('jwt-token-1', staff, [staff]);

    await vi.waitFor(() => {
      expect(useAuth.getState().tokenPersistError).toBe('Keystore locked');
    });

    expect(useAuth.getState().token).toBe('jwt-token-1');
    expect(useAuth.getState().account?.id).toBe(staff.id);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.join(' '))).toContain('Keystore locked');
  });

  it('clears tokenPersistError on a subsequent successful signIn', async () => {
    vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('Keystore locked'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    useAuth.getState().signIn('jwt-token-1', staff, [staff]);
    await vi.waitFor(() => {
      expect(useAuth.getState().tokenPersistError).toBe('Keystore locked');
    });

    vi.mocked(SecureStore.setItemAsync).mockResolvedValueOnce(undefined);
    useAuth.getState().signIn('jwt-token-2', staff, [staff]);

    await vi.waitFor(() => {
      expect(useAuth.getState().token).toBe('jwt-token-2');
      expect(useAuth.getState().tokenPersistError).toBeNull();
    });
  });
});
