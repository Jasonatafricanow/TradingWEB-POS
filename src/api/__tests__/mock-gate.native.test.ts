import { getDataSource, getDataSourceByKind, isDemoModeEnabled } from '@/api';
import { useSettings } from '@/stores/settings';

describe('runtime data source gating (Metro/Jest require resolution)', () => {
  const originalFlag = process.env.EXPO_PUBLIC_ENABLE_MOCK;

  afterEach(() => {
    if (originalFlag === undefined) {
      delete process.env.EXPO_PUBLIC_ENABLE_MOCK;
    } else {
      process.env.EXPO_PUBLIC_ENABLE_MOCK = originalFlag;
    }
    useSettings.setState({ dataSource: 'tradingweb' });
  });

  it('blocks mock and serves tradingweb when EXPO_PUBLIC_ENABLE_MOCK is unset', () => {
    delete process.env.EXPO_PUBLIC_ENABLE_MOCK;
    expect(isDemoModeEnabled()).toBe(false);
    expect(() => getDataSourceByKind('mock')).toThrow(/disabled/i);

    useSettings.setState({ dataSource: 'tradingweb' });
    expect(getDataSource().kind).toBe('tradingweb');
  });

  it('loads MockDataSource when EXPO_PUBLIC_ENABLE_MOCK is explicitly true', () => {
    process.env.EXPO_PUBLIC_ENABLE_MOCK = 'true';
    expect(isDemoModeEnabled()).toBe(true);
    expect(getDataSourceByKind('mock').kind).toBe('mock');

    useSettings.setState({ dataSource: 'mock' });
    expect(getDataSource().kind).toBe('mock');
  });
});
