import AsyncStorage from '@react-native-async-storage/async-storage';

const mockSecureStorage = new Map<string, string>();

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStorage.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStorage.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStorage.delete(key);
  }),
}));

// eslint-disable-next-line import/first
import * as SecureStore from 'expo-secure-store';

globalThis.fetch = jest.fn();

afterEach(async () => {
  await AsyncStorage.clear();
  mockSecureStorage.clear();
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key: string) => mockSecureStorage.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key: string, value: string) => {
    mockSecureStorage.set(key, value);
  });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key: string) => {
    mockSecureStorage.delete(key);
  });
  jest.mocked(globalThis.fetch).mockReset();
  jest.clearAllMocks();
});
