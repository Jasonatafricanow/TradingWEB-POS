import * as SecureStore from 'expo-secure-store';

import { HttpClient } from '@/api/client';
import type { PosBootstrapDto, PosOperatorSessionDto } from '@/api/contracts/pos';
import type { PosPermission } from '@/api/types';
import { applyRuntimeConfig, serverUrlWillChange, type RuntimeConfig } from '@/config/deployment';
import { normalizedServerOrigin } from '@/services/sourceIdentity';
import { useAuth } from '@/stores/auth';
import { useSettings } from '@/stores/settings';

const SESSION_KEY = 'twpos.operator-session.v1';
const DEVICE_KEY = 'twpos.installation-id.v1';

interface BoundOperatorSession extends PosOperatorSessionDto {
  issuerOrigin: string;
}

let currentSession: BoundOperatorSession | null = null;
let installationId: string | null = null;

const POS_PERMISSIONS = new Set<PosPermission>([
  'checkout', 'refund', 'exchange', 'discount', 'stock_adjust',
  'inventory_read', 'inventory_adjust', 'inventory_transfer',
  'purchase_order_read', 'purchase_order_create', 'purchase_order_receive',
]);

/** Fail closed on missing/unparseable/NaN timestamps as well as expired timestamps. */
export function isOperatorSessionExpired(expiresAt: string | null | undefined, now = Date.now()): boolean {
  if (typeof expiresAt !== 'string' || !expiresAt.trim()) return true;
  const ts = Date.parse(expiresAt);
  return !Number.isFinite(ts) || ts <= now;
}

function isSessionUsable(session: BoundOperatorSession | null): session is BoundOperatorSession {
  return Boolean(
    session
    && typeof session.token === 'string'
    && session.token.length > 0
    && normalizedServerOrigin(session.issuerOrigin)
    && !isOperatorSessionExpired(session.expiresAt),
  );
}

function sessionWithKnownPermissions(session: BoundOperatorSession): BoundOperatorSession {
  const permissions = Array.isArray(session.operator?.permissions)
    ? session.operator.permissions.filter((permission): permission is PosPermission =>
      POS_PERMISSIONS.has(permission as PosPermission))
    : [];
  return { ...session, operator: { ...session.operator, permissions } };
}

const http = new HttpClient(() => ({
  baseUrl: useSettings.getState().serverUrl,
  token: useAuth.getState().token,
  tokenIssuerOrigin: useAuth.getState().tokenIssuerOrigin,
  operatorSessionToken: getOperatorSessionToken(),
  operatorSessionIssuerOrigin: getOperatorSessionIssuerOrigin(),
  deviceId: getOperatorDeviceId(),
}));

function unwrap<T>(value: { data?: T } | T): T {
  return value && typeof value === 'object' && 'data' in value
    ? (value as { data: T }).data
    : value as T;
}

function makeInstallationId(): string {
  return `android-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

async function getInstallationId(): Promise<string> {
  if (installationId) return installationId;
  installationId = await SecureStore.getItemAsync(DEVICE_KEY);
  if (!installationId) {
    installationId = makeInstallationId();
    await SecureStore.setItemAsync(DEVICE_KEY, installationId);
  }
  return installationId;
}

async function persistSession(session: BoundOperatorSession | null): Promise<void> {
  if (session) {
    const sanitizedSession = sessionWithKnownPermissions(session);
    currentSession = sanitizedSession;
    useAuth.getState().applyOperatorPermissions(
      sanitizedSession.operator.staffId,
      sanitizedSession.operator.permissions as PosPermission[],
    );
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(sanitizedSession));
  } else {
    currentSession = null;
    await SecureStore.deleteItemAsync(SESSION_KEY);
  }
}

function taxRateToBps(value: string): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(number <= 1 ? number * 10_000 : number * 100);
}

function applyBootstrap(bootstrap: PosBootstrapDto): void {
  if (bootstrap.contract_version !== 'pos-v1') throw new Error('Unsupported POS contract version');
  const settings = useSettings.getState();
  settings.set({
    storeId: bootstrap.store.id,
    pricingVersion: bootstrap.pricing_version,
    currency: bootstrap.currency as typeof settings.currency,
    taxRateBps: taxRateToBps(bootstrap.tax_rate),
    store: { ...settings.store, name: bootstrap.store.name },
    paymentMethods: bootstrap.payment_methods.map((method) => ({
      method: method.code,
      label: method.label,
      enabled: true,
    })),
  });
}

async function createSession(staffId: string, pin: string, storeId: string): Promise<BoundOperatorSession> {
  const issuerOrigin = normalizedServerOrigin(useSettings.getState().serverUrl);
  if (!issuerOrigin) throw new Error('POS server URL is not configured');
  const deviceId = await getInstallationId();
  const response = await http.post<{ data: PosOperatorSessionDto }>('/api/admin/pos/operator-sessions', {
    staff_id: staffId,
    store_id: storeId,
    device_id: deviceId,
    pin,
  });
  const session = unwrap(response);
  if (session.operator.staffId !== staffId || session.operator.storeId !== storeId) {
    throw new Error('Operator session identity mismatch');
  }
  if (!session.token || isOperatorSessionExpired(session.expiresAt)) {
    throw new Error('Operator session expiration is invalid');
  }
  return { ...session, issuerOrigin };
}

export async function loadOperatorSession(): Promise<PosOperatorSessionDto | null> {
  await getInstallationId();
  const raw = await SecureStore.getItemAsync(SESSION_KEY);
  if (!raw) {
    currentSession = null;
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<BoundOperatorSession>;
    const issuerOrigin = normalizedServerOrigin(parsed.issuerOrigin);
    const activeOrigin = normalizedServerOrigin(useSettings.getState().serverUrl);
    if (
      !parsed.token
      || !issuerOrigin
      || (activeOrigin && activeOrigin !== issuerOrigin)
      || isOperatorSessionExpired(parsed.expiresAt)
    ) {
      await persistSession(null);
      return null;
    }
    const bound: BoundOperatorSession = {
      ...(parsed as PosOperatorSessionDto),
      issuerOrigin,
    };
    currentSession = sessionWithKnownPermissions(bound);
    useAuth.getState().applyOperatorPermissions(
      currentSession.operator.staffId,
      currentSession.operator.permissions as PosPermission[],
    );
    return currentSession;
  } catch {
    await persistSession(null);
    return null;
  }
}

export function getOperatorSessionToken(): string | null {
  return isSessionUsable(currentSession) ? currentSession.token : null;
}

export function getOperatorSessionIssuerOrigin(): string | null {
  return isSessionUsable(currentSession) ? currentSession.issuerOrigin : null;
}

export function getUsableOperatorSessionStaffId(): string | null {
  if (!isSessionUsable(currentSession)) return null;
  return currentSession.operator.staffId;
}

export function getUsableOperatorSessionPermissions(): PosPermission[] | null {
  if (!isSessionUsable(currentSession)) return null;
  return [...currentSession.operator.permissions] as PosPermission[];
}

export function getOperatorDeviceId(): string | null {
  return currentSession?.operator.deviceId ?? installationId;
}

export async function unlockOperator(
  staffId: string,
  pin: string,
  storeId: string,
): Promise<PosOperatorSessionDto> {
  const bootstrapResponse = await http.get<{ data: PosBootstrapDto }>(
    `/api/admin/pos/bootstrap?store_id=${encodeURIComponent(storeId)}`,
  );
  const bootstrap = unwrap(bootstrapResponse);
  if (bootstrap.store.id !== storeId) throw new Error('POS bootstrap store mismatch');
  applyBootstrap(bootstrap);

  const session = await createSession(staffId, pin, storeId);
  await persistSession(session);
  return session;
}

export async function lockOperator(): Promise<void> {
  try {
    if (!currentSession) await loadOperatorSession();
    const active = currentSession;
    const activeOrigin = normalizedServerOrigin(useSettings.getState().serverUrl);
    if (active && activeOrigin && active.issuerOrigin === activeOrigin) {
      await http.request('/api/admin/pos/operator-sessions/current', {
        method: 'DELETE',
        operatorSessionOverride: {
          token: active.token,
          deviceId: active.operator.deviceId,
          issuerOrigin: active.issuerOrigin,
        },
      });
    }
  } finally {
    await persistSession(null);
  }
}

export interface ReauthenticationCleanupResult {
  cleanupError: unknown | null;
}

/** Clear both authentication layers before the user signs in and opens a new operator session. */
export async function requireAccountReauthentication(): Promise<ReauthenticationCleanupResult> {
  let operatorCleanupFailed = false;
  let operatorCleanupError: unknown;
  try {
    await lockOperator();
  } catch (error) {
    operatorCleanupFailed = true;
    operatorCleanupError = error;
  }

  let accountCleanupFailed = false;
  let accountCleanupError: unknown;
  try {
    await useAuth.getState().signOut();
  } catch (error) {
    accountCleanupFailed = true;
    accountCleanupError = error;
  }

  if (accountCleanupFailed) throw accountCleanupError;
  return { cleanupError: operatorCleanupFailed ? operatorCleanupError : null };
}

/**
 * 更改服务器地址前强制撤销操作员会话并退出账号登录（仅在本地凭据清除后持久化新地址）。
 */
export async function changeServerUrlWithReauth(nextServerUrl: string): Promise<{
  changed: boolean;
  cleanupError: unknown | null;
}> {
  const trimmed = nextServerUrl.trim();
  const nextOrigin = normalizedServerOrigin(trimmed);
  if (!nextOrigin) {
    throw new Error('Invalid server URL');
  }
  const settings = useSettings.getState();
  if (!serverUrlWillChange(settings.serverUrl, trimmed)) {
    return { changed: false, cleanupError: null };
  }
  const cleanup = await requireAccountReauthentication();
  if (useAuth.getState().token || getOperatorSessionToken()) {
    throw new Error('Active credentials must be cleared before changing serverUrl');
  }
  settings.set({ serverUrl: trimmed, storeId: null, pricingVersion: null });
  return { changed: true, cleanupError: cleanup.cleanupError };
}

/**
 * 应用运行时部署配置；若 serverUrl 发生变更，先撤销操作员会话并退出账号登录再持久化。
 */
export async function applyRuntimeConfigWithReauth(cfg: RuntimeConfig): Promise<{
  reauthenticated: boolean;
  cleanupError: unknown | null;
}> {
  const settings = useSettings.getState();
  const changingServer = serverUrlWillChange(settings.serverUrl, cfg.serverUrl);
  if (!changingServer) {
    applyRuntimeConfig(settings, cfg);
    return { reauthenticated: false, cleanupError: null };
  }
  const cleanup = await requireAccountReauthentication();
  if (useAuth.getState().token || getOperatorSessionToken()) {
    throw new Error('Active credentials must be cleared before changing serverUrl');
  }
  applyRuntimeConfig(settings, cfg, { allowServerUrlChange: true });
  return { reauthenticated: true, cleanupError: cleanup.cleanupError };
}

export async function requestApproval(
  operation: string,
  resourceHash: string,
  managerId: string,
  pin: string,
): Promise<string> {
  const storeId = useSettings.getState().storeId;
  if (!storeId) throw new Error('POS store is not configured');
  const managerSession = await createSession(managerId, pin, storeId);
  // The manager session is scoped exclusively to this approval request and its immediate
  // revocation via per-request headers; module-global `currentSession` is never mutated,
  // and the manager session / PIN are never persisted.
  const scopedOverride = {
    token: managerSession.token,
    deviceId: managerSession.operator.deviceId,
    issuerOrigin: managerSession.issuerOrigin,
  };
  try {
    const response = await http.request<{ data: { token: string; expiresAt: string } }>(
      '/api/admin/pos/approvals',
      {
        method: 'POST',
        body: {
          operation,
          resource_hash: resourceHash,
          store_id: storeId,
        },
        operatorSessionOverride: scopedOverride,
      },
    );
    return unwrap(response).token;
  } finally {
    await http.request('/api/admin/pos/operator-sessions/current', {
      method: 'DELETE',
      operatorSessionOverride: scopedOverride,
    });
  }
}
