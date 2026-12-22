import * as SecureStore from 'expo-secure-store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Staff } from '@/api/types';
import { isManagerOrAdminRole, useAuth } from '@/stores/auth';

const staff: Staff = {
  id: 'staff-token-test',
  name: 'Cashier',
  role: 'staff',
  pin: '1234',
};

describe('auth token SecureStore persistence, origin binding, and role allowlist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuth.setState({
      token: null,
      tokenIssuerOrigin: null,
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

    useAuth.getState().signIn('jwt-token-1', staff, [staff], 'https://pos.example.test/api');

    await vi.waitFor(() => {
      expect(useAuth.getState().tokenPersistError).toBe('Keystore locked');
    });

    expect(useAuth.getState().token).toBe('jwt-token-1');
    expect(useAuth.getState().tokenIssuerOrigin).toBe('https://pos.example.test');
    expect(useAuth.getState().account?.id).toBe(staff.id);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.join(' '))).toContain('Keystore locked');
  });

  it('clears tokenPersistError on a subsequent successful signIn and restores bound origin on loadToken', async () => {
    vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('Keystore locked'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    useAuth.getState().signIn('jwt-token-1', staff, [staff], 'https://pos.example.test');
    await vi.waitFor(() => {
      expect(useAuth.getState().tokenPersistError).toBe('Keystore locked');
    });

    useAuth.getState().signIn('jwt-token-2', staff, [staff], 'HTTPS://POS.EXAMPLE.TEST:443/');

    await vi.waitFor(() => {
      expect(useAuth.getState().token).toBe('jwt-token-2');
      expect(useAuth.getState().tokenIssuerOrigin).toBe('https://pos.example.test');
      expect(useAuth.getState().tokenPersistError).toBeNull();
    });

    useAuth.setState({ token: null, tokenIssuerOrigin: null, tokenLoaded: false });
    await useAuth.getState().loadToken();
    expect(useAuth.getState()).toMatchObject({
      token: 'jwt-token-2',
      tokenIssuerOrigin: 'https://pos.example.test',
      tokenLoaded: true,
    });
  });

  it('fails closed on legacy unbound plain-string token in SecureStore', async () => {
    await SecureStore.setItemAsync('twpos.token.v2', 'raw-legacy-jwt-without-origin');
    await useAuth.getState().loadToken();

    expect(useAuth.getState()).toMatchObject({
      token: null,
      tokenIssuerOrigin: null,
      tokenLoaded: true,
    });
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('twpos.token.v2');
  });

  it('enforces explicit allowlist for manager/admin roles (fail-closed on staff/undefined/unknown)', () => {
    expect(isManagerOrAdminRole('admin')).toBe(true);
    expect(isManagerOrAdminRole('manager')).toBe(true);
    expect(isManagerOrAdminRole('staff')).toBe(false);
    expect(isManagerOrAdminRole('operator')).toBe(false);
    expect(isManagerOrAdminRole('')).toBe(false);
    expect(isManagerOrAdminRole(undefined)).toBe(false);
    expect(isManagerOrAdminRole(null)).toBe(false);
  });
});
