export function isDemoModeEnabled(): boolean {
  return process.env.EXPO_PUBLIC_ENABLE_MOCK === 'true';
}

export function resolveEnabledDataSource(
  source: 'mock' | 'tradingweb',
): 'mock' | 'tradingweb' {
  return source === 'mock' && isDemoModeEnabled() ? 'mock' : 'tradingweb';
}

export function parseAllowedDataSource(
  value: unknown,
): 'mock' | 'tradingweb' | null {
  if (value === 'tradingweb') return 'tradingweb';
  if (value === 'mock' && isDemoModeEnabled()) return 'mock';
  return null;
}

export function dataSourceOptions(labels: {
  tradingweb: string;
  demo: string;
}): { value: 'mock' | 'tradingweb'; label: string }[] {
  const options: { value: 'mock' | 'tradingweb'; label: string }[] = [
    { value: 'tradingweb', label: labels.tradingweb },
  ];
  if (isDemoModeEnabled()) {
    options.push({ value: 'mock', label: labels.demo });
  }
  return options;
}

export function coercePersistedDataSource<T extends { dataSource?: unknown }>(persisted: T): T {
  if (persisted && (persisted.dataSource === 'mock' || persisted.dataSource === 'tradingweb')) {
    persisted.dataSource = resolveEnabledDataSource(persisted.dataSource);
  }
  return persisted;
}

export function coerceSettingsDataSourcePatch<T extends { dataSource?: 'mock' | 'tradingweb' }>(patch: T): T {
  if (patch.dataSource === undefined) return patch;
  return { ...patch, dataSource: resolveEnabledDataSource(patch.dataSource) };
}

export function coerceRehydratedDataSource(
  state?: { dataSource: 'mock' | 'tradingweb'; set: (p: { dataSource: 'mock' | 'tradingweb' }) => void },
): void {
  if (!state) return;
  const resolved = resolveEnabledDataSource(state.dataSource);
  if (resolved !== state.dataSource) state.set({ dataSource: resolved });
}
