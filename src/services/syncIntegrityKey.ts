// 同步队列完整性密钥：HMAC 密钥存 expo-secure-store（iOS Keychain / Android Keystore），
// 不落 AsyncStorage，避免 rooted 设备上被读取后重算指纹。
import * as SecureStore from 'expo-secure-store';
import { sha256Hex } from '@/utils/hash';

const SYNC_HMAC_KEY = 'twpos.sync-hmac.v1';
const HEX_KEY_RE = /^[0-9a-f]{64}$/i;

type GlobalCryptoProviders = {
  crypto?: {
    getRandomValues?: (array: Uint8Array) => Uint8Array;
    randomUUID?: () => string;
  };
  expo?: {
    uuidv4?: () => string;
    modules?: {
      ExpoCrypto?: {
        getRandomBytes?: (byteCount: number) => Uint8Array;
        getRandomValues?: (array: Uint8Array) => Uint8Array;
      };
    };
  };
};

function generateCsprngKeyHex(): string | null {
  const g = globalThis as unknown as GlobalCryptoProviders;

  // 1. Web Crypto API (Node 19+, browsers, RN with Web Crypto polyfill)
  if (g.crypto && typeof g.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(32);
    g.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // 2. ExpoCrypto native module if present on Expo global host
  const expoCrypto = g.expo?.modules?.ExpoCrypto;
  if (expoCrypto && typeof expoCrypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(32);
    expoCrypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  if (expoCrypto && typeof expoCrypto.getRandomBytes === 'function') {
    const bytes = expoCrypto.getRandomBytes(32);
    if (bytes && bytes.length === 32) {
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  }

  // 3. Web Crypto randomUUID (3 * 122 bits of CSPRNG entropy -> SHA-256 = 256-bit key)
  if (g.crypto && typeof g.crypto.randomUUID === 'function') {
    return sha256Hex(`${g.crypto.randomUUID()}:${g.crypto.randomUUID()}:${g.crypto.randomUUID()}`);
  }

  // 4. Expo Modules Core native CSPRNG uuidv4 (java.util.UUID.randomUUID / NSUUID on Android & iOS)
  if (g.expo && typeof g.expo.uuidv4 === 'function') {
    return sha256Hex(`${g.expo.uuidv4()}:${g.expo.uuidv4()}:${g.expo.uuidv4()}`);
  }

  // Never fall back to Math.random() / Date.now() — fail closed.
  return null;
}

/** 读取或生成 32 字节随机 HMAC 密钥（hex）；SecureStore 或 CSPRNG 不可用时返回 null（调用方必须 fail-closed）。 */
export async function getSyncHmacKey(): Promise<string | null> {
  try {
    const existing = await SecureStore.getItemAsync(SYNC_HMAC_KEY);
    if (existing && HEX_KEY_RE.test(existing)) return existing.toLowerCase();
    const hex = generateCsprngKeyHex();
    if (!hex || !HEX_KEY_RE.test(hex)) return null;
    await SecureStore.setItemAsync(SYNC_HMAC_KEY, hex);
    return hex;
  } catch {
    return null;
  }
}
