import { afterEach, describe, expect, it, vi } from 'vitest';

describe('branding', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('falls back to the default brand', async () => {
    const { getBrand, DEFAULT_BRAND } = await import('./branding');
    expect(getBrand()).toEqual(DEFAULT_BRAND);
  });

  it('reads build-time env overrides and ignores non-https logos', async () => {
    vi.stubEnv('EXPO_PUBLIC_POS_BRAND_NAME', 'Demo Shop');
    vi.stubEnv('EXPO_PUBLIC_POS_BRAND_LOGO_URL', 'http://insecure.example/logo.png');
    const { getBrand } = await import('./branding');
    expect(getBrand().name).toBe('Demo Shop');
    expect(getBrand().logo).toBeUndefined();
  });

  it('lets runtime setBrand win over env', async () => {
    vi.stubEnv('EXPO_PUBLIC_POS_BRAND_NAME', 'Demo Shop');
    const { getBrand, setBrand } = await import('./branding');
    setBrand({ name: 'Runtime Shop', logo: { uri: 'https://cdn.example/logo.png' } });
    expect(getBrand()).toMatchObject({ name: 'Runtime Shop', logo: { uri: 'https://cdn.example/logo.png' } });
  });
});
