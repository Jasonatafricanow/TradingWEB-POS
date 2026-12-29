import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDataSource, getDataSourceByKind, isDemoModeEnabled } from '@/api';
import {
  dataSourceOptions,
  parseAllowedDataSource,
  resolveEnabledDataSource,
} from '@/api/dataSourcePolicy';
import { getBuildConfig, parseRuntimeConfig } from '@/config/deployment';
import { migrateSettingsState, useSettings } from '@/stores/settings';

const BUNDLE_CHECK_SCRIPT = resolve(process.cwd(), 'scripts', 'verify-android-bundle.mjs');

describe('build-time MockDataSource gate', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    useSettings.setState({ dataSource: 'tradingweb' });
  });

  it('disables MockDataSource by default when EXPO_PUBLIC_ENABLE_MOCK is unset or false', () => {
    vi.stubEnv('EXPO_PUBLIC_ENABLE_MOCK', '');
    expect(() => getDataSourceByKind('mock')).toThrow(/disabled/i);
    expect(isDemoModeEnabled()).toBe(false);
    expect(resolveEnabledDataSource('mock')).toBe('tradingweb');
    expect(parseAllowedDataSource('mock')).toBeNull();
    expect(parseAllowedDataSource('tradingweb')).toBe('tradingweb');
    expect(dataSourceOptions({ tradingweb: 'TW', demo: 'Demo' })).toEqual([
      { value: 'tradingweb', label: 'TW' },
    ]);

    useSettings.setState({ dataSource: 'mock' });
    expect(() => getDataSource()).toThrow(/disabled/i);
    useSettings.getState().set({ dataSource: 'mock' });
    expect(useSettings.getState().dataSource).toBe('tradingweb');
    expect(migrateSettingsState({ dataSource: 'mock' }, 4).dataSource).toBe('tradingweb');

    vi.stubEnv('EXPO_PUBLIC_ENABLE_MOCK', 'false');
    expect(() => getDataSourceByKind('mock')).toThrow(/disabled/i);
    expect(isDemoModeEnabled()).toBe(false);
  });

  it('blocks mock dataSource in deployment config when EXPO_PUBLIC_ENABLE_MOCK is unset and allows when true', () => {
    vi.stubEnv('EXPO_PUBLIC_ENABLE_MOCK', '');
    vi.stubEnv('POS_DEFAULT_SOURCE', 'mock');
    expect(getBuildConfig().dataSource).toBe('tradingweb');
    expect(parseRuntimeConfig('dataSource=mock')).toBeNull();
    expect(parseRuntimeConfig('{"dataSource":"mock","currency":"USD"}')).toEqual({
      currency: 'USD',
    });

    vi.stubEnv('EXPO_PUBLIC_ENABLE_MOCK', 'true');
    expect(isDemoModeEnabled()).toBe(true);
    expect(resolveEnabledDataSource('mock')).toBe('mock');
    expect(getBuildConfig().dataSource).toBe('mock');
    expect(parseRuntimeConfig('dataSource=mock')).toEqual({ dataSource: 'mock' });
    expect(dataSourceOptions({ tradingweb: 'TW', demo: 'Demo' })).toEqual([
      { value: 'tradingweb', label: 'TW' },
      { value: 'mock', label: 'Demo' },
    ]);
  });

  it('fails bundle verification when MockDataSource markers leak and passes when clean', () => {
    const dir = mkdtempSync(join(tmpdir(), 'twpos-bundle-check-'));
    try {
      const dirtyBundle = join(dir, 'dirty.bundle');
      const cleanBundle = join(dir, 'clean.bundle');
      writeFileSync(dirtyBundle, 'var x = "MockDataSource"; var email = "zhangsan@store.com";', 'utf8');
      writeFileSync(cleanBundle, 'var x = "TradingWebDataSource";', 'utf8');

      const env = { ...process.env };
      delete env.EXPO_PUBLIC_ENABLE_MOCK;

      let dirtyExit = 0;
      let dirtyStderr = '';
      try {
        execFileSync(process.execPath, [BUNDLE_CHECK_SCRIPT, dirtyBundle], {
          env,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (error) {
        const err = error as { status?: number; stderr?: string };
        dirtyExit = err.status ?? 1;
        dirtyStderr = String(err.stderr ?? '');
      }
      expect(dirtyExit).toBe(1);
      expect(dirtyStderr).toContain('MockDataSource');
      expect(dirtyStderr).toContain('zhangsan@store.com');

      const cleanOutput = execFileSync(process.execPath, [BUNDLE_CHECK_SCRIPT, cleanBundle], {
        env,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      expect(cleanOutput).toContain('[bundle-check] PASS');

      // When EXPO_PUBLIC_ENABLE_MOCK=true, mock markers are permitted, but missing files and bundle size ceilings still fail closed
      const mockEnv = { ...env, EXPO_PUBLIC_ENABLE_MOCK: 'true' };
      const mockPassOutput = execFileSync(process.execPath, [BUNDLE_CHECK_SCRIPT, dirtyBundle], {
        env: mockEnv,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      expect(mockPassOutput).toContain('[bundle-check] PASS (EXPO_PUBLIC_ENABLE_MOCK=true)');

      let missingMockExit = 0;
      try {
        execFileSync(process.execPath, [BUNDLE_CHECK_SCRIPT, join(dir, 'nonexistent.bundle')], {
          env: mockEnv,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (error) {
        missingMockExit = (error as { status?: number }).status ?? 1;
      }
      expect(missingMockExit).toBe(1);

      let oversizedMockExit = 0;
      let oversizedMockStderr = '';
      try {
        execFileSync(process.execPath, [BUNDLE_CHECK_SCRIPT, dirtyBundle], {
          env: { ...mockEnv, POS_MAX_ANDROID_BUNDLE_BYTES: '10' },
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (error) {
        const err = error as { status?: number; stderr?: string };
        oversizedMockExit = err.status ?? 1;
        oversizedMockStderr = String(err.stderr ?? '');
      }
      expect(oversizedMockExit).toBe(1);
      expect(oversizedMockStderr).toContain('exceeds ceiling');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
