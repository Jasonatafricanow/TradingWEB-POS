import * as SecureStore from 'expo-secure-store';
import { afterEach, vi } from 'vitest';

const {
  storage,
  secureStorage,
  defaultSecureGet,
  defaultSecureSet,
  defaultSecureDelete,
} = vi.hoisted(() => {
  const storageMap = new Map<string, string>();
  const secureMap = new Map<string, string>();
  return {
    storage: storageMap,
    secureStorage: secureMap,
    defaultSecureGet: async (key: string) => secureMap.get(key) ?? null,
    defaultSecureSet: async (key: string, value: string) => {
      secureMap.set(key, value);
    },
    defaultSecureDelete: async (key: string) => {
      secureMap.delete(key);
    },
  };
});

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storage.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      storage.delete(key);
    }),
    clear: vi.fn(async () => {
      storage.clear();
    }),
  },
}));

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(defaultSecureGet),
  setItemAsync: vi.fn(defaultSecureSet),
  deleteItemAsync: vi.fn(defaultSecureDelete),
}));

vi.stubGlobal('fetch', vi.fn());

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(globalThis.fetch).mockReset();
  storage.clear();
  secureStorage.clear();
  vi.mocked(SecureStore.getItemAsync).mockImplementation(defaultSecureGet);
  vi.mocked(SecureStore.setItemAsync).mockImplementation(defaultSecureSet);
  vi.mocked(SecureStore.deleteItemAsync).mockImplementation(defaultSecureDelete);
});
