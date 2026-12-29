import { ApiError, errorMessage } from '@/api';
import type { PendingOrderSourceScope, PosDataSource } from '@/api/types';
import type { PendingOrder, SyncErrorSnapshot } from '@/stores/pending';
import { recordTelemetry } from '@/services/telemetry';
import { getSyncHmacKey } from '@/services/syncIntegrityKey';
import {
  normalizedServerUrl,
  normalizePendingOrderSourceScope,
  samePendingOrderSourceScope,
  type NormalizedPendingOrderSourceScope,
} from '@/services/sourceIdentity';
import { hmacSha256Hex, timingSafeEqualHex } from '@/utils/hash';

type SyncDecision = 'retry' | 'reauth' | 'block';

/**
 * What to do with a queued offline sale after a failed replay. The sale already happened, so a
 * server rejection must never make it disappear (TradingWEB ADR-0001):
 * - `retry`: transient (network, 5xx, retryable) → stays pending, retried automatically.
 * - `wait`: replayed under the wrong cashier session → stays pending until the seller signs in.
 * - `reauth`: account session expired → blocked until re-authentication (unchanged).
 * - `reconcile`: the server refused the sale itself (e.g. price changed) or the error is unknown →
 *   kept as needs_reconcile, not retried automatically; retry or manager-approved delete by hand.
 */
type ReplayDecision = 'retry' | 'wait' | 'reauth' | 'block' | 'reconcile';

export function classifyReplayError(error: ApiError): ReplayDecision {
  if (error.status === 401) return 'reauth';
  if (error.code === 'PENDING_SCOPE_MISMATCH' || error.code === 'PENDING_REQUEST_INTEGRITY') return 'block';
  if (error.code === 'OPERATOR_MISMATCH') return 'wait';
  if (error.retryable) return 'retry';
  return 'reconcile';
}

interface PendingAutoSyncEligibility {
  pendingCount: number;
  dataSource: 'mock' | 'tradingweb';
  token: string | null;
  locked: boolean;
  staffId: string | null;
  operatorSessionStaffId: string | null;
}

/** Avoid turning an expected cold-start or locked state into a permanent 401 block. */
export function canAutoSyncPending(eligibility: PendingAutoSyncEligibility): boolean {
  return eligibility.pendingCount > 0
    && eligibility.dataSource === 'tradingweb'
    && !!eligibility.token
    && !eligibility.locked
    && !!eligibility.staffId
    && eligibility.operatorSessionStaffId === eligibility.staffId;
}

export function classifySyncError(error: ApiError): SyncDecision {
  if (error.status === 401) return 'reauth';
  if (error.status >= 400 && error.status < 500) return 'block';
  if (error.retryable) return 'retry';
  return 'block';
}

/** The checkout gate and replay state machine share this fail-closed decision. */
export function shouldQueuePendingOrder(error: unknown): error is ApiError {
  return error instanceof ApiError && classifySyncError(error) === 'retry';
}

interface PendingOrderIntegrityFields {
  idempotencyKey: string;
  createdAt: string;
  sourceScope: Readonly<PendingOrderSourceScope>;
  request: Readonly<PendingOrder['request']>;
}

const HMAC_HASH_RE = /^hmac-([0-9a-f]{64})$/;

/** 规范化待同步单 HMAC 载荷：覆盖幂等键、创建时间、源范围（serverUrl/storeId/pricingVersion）与请求体。 */
function buildPendingIntegrityPayload(fields: PendingOrderIntegrityFields): string {
  return JSON.stringify({
    v: 2,
    idempotencyKey: fields.idempotencyKey,
    createdAt: fields.createdAt,
    sourceScope: {
      serverUrl: normalizedServerUrl(fields.sourceScope.serverUrl),
      storeId: fields.sourceScope.storeId.trim(),
      pricingVersion: fields.sourceScope.pricingVersion.trim(),
    },
    request: fields.request,
  });
}

/** 带密钥的 HMAC-SHA256 指纹（密钥存 SecureStore，防重算篡改）。 */
export async function hmacPendingOrder(
  fields: PendingOrderIntegrityFields,
  keyHex: string,
): Promise<string> {
  return `hmac-${hmacSha256Hex(keyHex, buildPendingIntegrityPayload(fields))}`;
}

export function syncErrorSnapshot(error: ApiError): SyncErrorSnapshot {
  return {
    message: error.message,
    status: error.status,
    code: error.code,
    retryable: error.retryable,
    occurredAt: new Date().toISOString(),
  };
}

function failClosedError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError(errorMessage(error), 0, undefined, 'SYNC_UNKNOWN_ERROR', false);
}

function integrityError(): ApiError {
  return new ApiError(
    'Pending order integrity check failed. The order was not sent to the server.',
    0,
    undefined,
    'PENDING_REQUEST_INTEGRITY',
    false,
  );
}

function scopeMismatchError(): ApiError {
  return new ApiError(
    'Pending order source scope does not match the active authenticated store. The order was not sent to the server.',
    0,
    undefined,
    'PENDING_SCOPE_MISMATCH',
    false,
  );
}

function resolveActivePendingScope(source: PosDataSource): NormalizedPendingOrderSourceScope | null {
  if (typeof source.getPendingOrderScope === 'function') {
    return normalizePendingOrderSourceScope(source.getPendingOrderScope());
  }
  return null;
}

/**
 * 严格校验待同步单 HMAC-SHA256 指纹（fail-closed）：
 * - 拒绝任何无密钥 fnv1a- 降级指纹，绝不透明重签无密钥记录。
 * - SecureStore 密钥不可用、字段篡改（含 idempotencyKey/createdAt/sourceScope/request）或摘要不符一律阻断。
 * - 使用定长比较 timingSafeEqualHex 比对摘要。
 */
async function resolveIntegrity(order: PendingOrder): Promise<{
  order: PendingOrder;
  sourceScope: NormalizedPendingOrderSourceScope | null;
  ok: boolean;
}> {
  if (!order.idempotencyKey || order.idempotencyKey !== order.request.clientRef) {
    return { order, sourceScope: null, ok: false };
  }
  if (!order.createdAt || !Number.isFinite(Date.parse(order.createdAt))) {
    return { order, sourceScope: null, ok: false };
  }
  const sourceScope = normalizePendingOrderSourceScope(order.sourceScope);
  if (!sourceScope) {
    return { order, sourceScope: null, ok: false };
  }
  const match = typeof order.requestHash === 'string' ? HMAC_HASH_RE.exec(order.requestHash) : null;
  if (!match) {
    return { order, sourceScope: null, ok: false };
  }
  const key = await getSyncHmacKey();
  if (!key) {
    return { order, sourceScope: null, ok: false };
  }
  const expected = await hmacPendingOrder({
    idempotencyKey: order.idempotencyKey,
    createdAt: order.createdAt,
    sourceScope,
    request: order.request,
  }, key);
  const expectedDigest = expected.slice('hmac-'.length);
  const ok = timingSafeEqualHex(match[1], expectedDigest);
  return { order, sourceScope: ok ? sourceScope : null, ok };
}

export async function syncPendingOrder(order: PendingOrder, source: PosDataSource, pendingCount = 1): Promise<PendingOrder> {
  if (order.status !== 'pending') return order;

  const resolved = await resolveIntegrity(order);
  if (!resolved.ok || !resolved.sourceScope) {
    if (order.legacyPreV4 === true) {
      return { ...order, status: 'needs_reconcile' };
    }
    return { ...order, status: 'blocked', lastError: syncErrorSnapshot(integrityError()) };
  }

  const activeScope = resolveActivePendingScope(source);
  if (!samePendingOrderSourceScope(resolved.sourceScope, activeScope)) {
    return { ...order, status: 'blocked', lastError: syncErrorSnapshot(scopeMismatchError()) };
  }

  const attempting: PendingOrder = {
    ...resolved.order,
    status: 'syncing',
    attempts: order.attempts + 1,
    lastAttemptAt: new Date().toISOString(),
  };

  try {
    // Every queued order is a sale the till already completed, so it is replayed as a fact
    // with its verified immutable sourceScope.
    const serverOrder = await source.createOrder(attempting.request, {
      occurredAt: order.createdAt,
      sourceScope: resolved.sourceScope,
    });
    return {
      ...attempting,
      status: 'synced',
      serverOrderId: serverOrder.id,
    };
  } catch (caught) {
    const error = failClosedError(caught);
    const decision = classifyReplayError(error);
    void recordTelemetry({ type: 'sync_failed', code: error.code ?? `HTTP_${error.status}`, pendingCount }).catch(() => {});
    return {
      ...attempting,
      status: decision === 'retry' || decision === 'wait'
        ? 'pending'
        : decision === 'reauth' || decision === 'block' ? 'blocked' : 'needs_reconcile',
      lastError: syncErrorSnapshot(error),
    };
  }
}
