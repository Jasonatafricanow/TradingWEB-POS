import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api';
import type { CreateOrderInput, PendingOrderSourceScope, PosDataSource } from '@/api/types';
import type { PendingOrder } from '@/stores/pending';
import {
  canAutoSyncPending,
  classifyReplayError,
  classifySyncError,
  hmacPendingOrder,
  shouldQueuePendingOrder,
  syncPendingOrder,
} from '../sync';

const mockGetSyncHmacKey = vi.fn<() => Promise<string | null>>();

vi.mock('@/services/syncIntegrityKey', () => ({
  getSyncHmacKey: () => mockGetSyncHmacKey(),
}));

const HMAC_KEY = 'ab'.repeat(32);

const SCOPE: PendingOrderSourceScope = {
  serverUrl: 'https://example.test',
  storeId: 'store-1',
  pricingVersion: 'pricing-v1',
};

const request: CreateOrderInput = {
  clientRef: 'pos-replay-001',
  staffId: 'staff-1',
  staffName: 'Cashier',
  customerId: null,
  customerName: null,
  note: null,
  currency: 'ZAR',
  items: [],
  discount: null,
  subtotalCents: 1000,
  discountCents: 0,
  taxCents: 0,
  totalCents: 1000,
  payments: [],
};

const snapshot = {
  message: 'offline',
  status: 0,
  code: 'NETWORK',
  retryable: true,
  occurredAt: '2026-07-17T00:00:00.000Z',
};

function legacyFnv1aHash(input: CreateOrderInput): string {
  const json = JSON.stringify(input);
  let hash = 2166136261;
  for (let index = 0; index < json.length; index += 1) {
    hash ^= json.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16)}`;
}

async function signedPendingOrder(overrides: Partial<PendingOrder> = {}, key = HMAC_KEY): Promise<PendingOrder> {
  const createdAt = overrides.createdAt ?? '2026-07-17T00:00:00.000Z';
  const sourceScope = overrides.sourceScope === undefined ? SCOPE : overrides.sourceScope;
  const req = overrides.request ?? request;
  const idempotencyKey = overrides.idempotencyKey ?? 'pos-replay-001';
  const requestHash = overrides.requestHash ?? (sourceScope
    ? await hmacPendingOrder({ idempotencyKey, createdAt, sourceScope, request: req }, key)
    : '');
  return {
    id: 'pending-1',
    idempotencyKey,
    requestHash,
    sourceScope,
    request: req,
    status: 'pending',
    createdAt,
    firstError: snapshot,
    lastError: snapshot,
    attempts: 0,
    lastAttemptAt: null,
    serverOrderId: null,
    ...overrides,
  };
}

function makeSource(
  createOrder: ReturnType<typeof vi.fn>,
  activeScope: PendingOrderSourceScope | null = SCOPE,
): PosDataSource {
  return {
    createOrder,
    getPendingOrderScope: () => activeScope,
  } as unknown as PosDataSource;
}

describe('classifySyncError', () => {
  it.each([
    [{ pendingCount: 1, dataSource: 'tradingweb', token: null, locked: false, staffId: 'staff-1', operatorSessionStaffId: 'staff-1' }, false],
    [{ pendingCount: 1, dataSource: 'tradingweb', token: 'account-token', locked: true, staffId: 'staff-1', operatorSessionStaffId: 'staff-1' }, false],
    [{ pendingCount: 1, dataSource: 'tradingweb', token: 'account-token', locked: false, staffId: null, operatorSessionStaffId: 'staff-1' }, false],
    [{ pendingCount: 1, dataSource: 'tradingweb', token: 'account-token', locked: false, staffId: 'staff-1', operatorSessionStaffId: null }, false],
    [{ pendingCount: 1, dataSource: 'tradingweb', token: 'account-token', locked: false, staffId: 'staff-1', operatorSessionStaffId: 'staff-2' }, false],
    [{ pendingCount: 1, dataSource: 'tradingweb', token: 'account-token', locked: false, staffId: 'staff-1', operatorSessionStaffId: 'staff-1' }, true],
  ])('allows automatic sync only for an unlocked authenticated matching operator session', (input, expected) => {
    expect(canAutoSyncPending(input as Parameters<typeof canAutoSyncPending>[0])).toBe(expected);
  });

  it('uses the Task 6 retryable contract instead of inferring from error class', () => {
    expect(classifySyncError(new ApiError('offline', 0, null, 'NETWORK', true))).toBe('retry');
    expect(classifySyncError(new ApiError('unavailable', 503, null, 'UNAVAILABLE', true))).toBe('retry');
    expect(classifySyncError(new ApiError('expired', 401, null, 'AUTH_REQUIRED', false))).toBe('reauth');
    expect(classifySyncError(new ApiError('conflict', 409, null, 'CONFLICT', false))).toBe('block');
    expect(classifySyncError(new ApiError('missing', 404, null, 'NOT_FOUND', false))).toBe('block');
    expect(classifySyncError(new ApiError('conflict', 409, null, 'CONFLICT', true))).toBe('block');
    expect(classifySyncError(new ApiError('expired', 401, null, 'AUTH_REQUIRED', true))).toBe('reauth');
  });

  it.each([
    [401, 'AUTH_REQUIRED'],
    [409, 'CONFLICT'],
  ])('never queues retryable HTTP %i checkout errors', (status, code) => {
    expect(shouldQueuePendingOrder(new ApiError('malformed retryability', status, null, code, true))).toBe(false);
  });

  it('queues only a retryable non-4xx ApiError', () => {
    expect(shouldQueuePendingOrder(new ApiError('offline', 0, null, 'NETWORK', true))).toBe(true);
  });
});

describe('classifyReplayError', () => {
  it('never turns a refused offline sale into a dead end', () => {
    expect(classifyReplayError(new ApiError('offline', 0, null, 'NETWORK', true))).toBe('retry');
    expect(classifyReplayError(new ApiError('expired', 401, null, 'AUTH_REQUIRED', false))).toBe('reauth');
    expect(classifyReplayError(new ApiError('mismatch', 403, null, 'OPERATOR_MISMATCH', false))).toBe('wait');
    expect(classifyReplayError(new ApiError('scope', 0, null, 'PENDING_SCOPE_MISMATCH', false))).toBe('block');
    expect(classifyReplayError(new ApiError('price', 409, null, 'PRICING_CHANGED', false))).toBe('reconcile');
    expect(classifyReplayError(new ApiError('unknown', 0, null, 'SYNC_UNKNOWN_ERROR', false))).toBe('reconcile');
  });
});

describe('syncPendingOrder', () => {
  beforeEach(() => {
    mockGetSyncHmacKey.mockReset().mockResolvedValue(HMAC_KEY);
  });

  it('returns retryable network failures to pending', async () => {
    const createOrder = vi.fn().mockRejectedValue(new ApiError('offline', 0, null, 'NETWORK', true));

    const result = await syncPendingOrder(await signedPendingOrder(), makeSource(createOrder));

    expect(result).toMatchObject({ status: 'pending', attempts: 1, lastError: { code: 'NETWORK' } });
  });

  it('blocks HTTP 401 to require reauthentication', async () => {
    const createOrder = vi.fn().mockRejectedValue(new ApiError('expired', 401, null, 'AUTH_REQUIRED', false));

    const result = await syncPendingOrder(await signedPendingOrder(), makeSource(createOrder));

    expect(result).toMatchObject({ status: 'blocked', attempts: 1, lastError: { status: 401 } });
  });

  it.each([404, 409])('keeps a sale the server refused (HTTP %i) as needs_reconcile, never dropped', async (status) => {
    const createOrder = vi.fn().mockRejectedValue(new ApiError('conflict', status, null, 'CONFLICT', false));

    const result = await syncPendingOrder(await signedPendingOrder(), makeSource(createOrder));

    expect(result).toMatchObject({ status: 'needs_reconcile', attempts: 1, lastError: { status } });
  });

  it('replays every queued order as an offline fact with its sale time and verified sourceScope', async () => {
    const createOrder = vi.fn().mockResolvedValue({ id: 'server-order-1' });
    const order = await signedPendingOrder();

    await syncPendingOrder(order, makeSource(createOrder));

    expect(createOrder).toHaveBeenCalledWith(request, {
      occurredAt: order.createdAt,
      sourceScope: SCOPE,
    });
  });

  it('waits in pending when replayed under another cashier session', async () => {
    const createOrder = vi.fn().mockRejectedValue(new ApiError('mismatch', 403, null, 'OPERATOR_MISMATCH', false));

    const result = await syncPendingOrder(await signedPendingOrder(), makeSource(createOrder));

    expect(result).toMatchObject({ status: 'pending', lastError: { code: 'OPERATOR_MISMATCH' } });
  });

  it('records the server order ID when an idempotent replay succeeds', async () => {
    const createOrder = vi.fn().mockResolvedValue({ id: 'server-order-7' });
    const order = await signedPendingOrder();

    const result = await syncPendingOrder(order, makeSource(createOrder));

    expect(createOrder).toHaveBeenCalledWith(request, {
      occurredAt: '2026-07-17T00:00:00.000Z',
      sourceScope: SCOPE,
    });
    expect(result).toMatchObject({ status: 'synced', serverOrderId: 'server-order-7', attempts: 1 });
  });

  it('rejects unkeyed fnv1a- downgrade attack (never transparently re-signs)', async () => {
    const createOrder = vi.fn();
    const downgraded = await signedPendingOrder({
      requestHash: legacyFnv1aHash(request),
    });

    const result = await syncPendingOrder(downgraded, makeSource(createOrder));

    expect(createOrder).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'blocked',
      attempts: 0,
      lastError: { code: 'PENDING_REQUEST_INTEGRITY', retryable: false },
    });
  });

  it('fails closed when SecureStore HMAC key cannot be loaded', async () => {
    mockGetSyncHmacKey.mockResolvedValue(null);
    const createOrder = vi.fn();
    const order = await signedPendingOrder();

    const result = await syncPendingOrder(order, makeSource(createOrder));

    expect(createOrder).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'blocked',
      attempts: 0,
      lastError: { code: 'PENDING_REQUEST_INTEGRITY', retryable: false },
    });
  });

  it.each([
    ['idempotency key and request clientRef differ', (order: PendingOrder) => ({
      ...order,
      idempotencyKey: 'pos-other-key',
    })],
    ['createdAt is tampered after signing', (order: PendingOrder) => ({
      ...order,
      createdAt: '2026-07-18T00:00:00.000Z',
    })],
    ['sourceScope.storeId is tampered after signing', (order: PendingOrder) => ({
      ...order,
      sourceScope: { ...SCOPE, storeId: 'store-2' },
    })],
    ['sourceScope.serverUrl is tampered after signing', (order: PendingOrder) => ({
      ...order,
      sourceScope: { ...SCOPE, serverUrl: 'https://evil.example.test' },
    })],
    ['sourceScope.pricingVersion is tampered after signing', (order: PendingOrder) => ({
      ...order,
      sourceScope: { ...SCOPE, pricingVersion: 'pricing-v2' },
    })],
    ['sourceScope is missing', (order: PendingOrder) => ({
      ...order,
      sourceScope: null,
    })],
    ['request total is tampered after signing', (order: PendingOrder) => ({
      ...order,
      request: { ...order.request, totalCents: 1 },
    })],
    ['HMAC digest is forged', (order: PendingOrder) => ({
      ...order,
      requestHash: 'hmac-' + '00'.repeat(32),
    })],
  ])('blocks replay when %s without calling the server', async (_reason, mutate) => {
    const createOrder = vi.fn();
    const base = await signedPendingOrder();

    const result = await syncPendingOrder(mutate(base), makeSource(createOrder));

    expect(createOrder).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'blocked',
      attempts: 0,
      lastError: { code: 'PENDING_REQUEST_INTEGRITY', retryable: false },
    });
  });

  it.each([
    ['different storeId', { ...SCOPE, storeId: 'store-other' }],
    ['different serverUrl', { ...SCOPE, serverUrl: 'https://other.example.test' }],
    ['different pricingVersion', { ...SCOPE, pricingVersion: 'pricing-v2' }],
    ['no active authenticated scope', null],
  ])('blocks cross-scope replay when active scope has %s without calling the server', async (_label, activeScope) => {
    const createOrder = vi.fn();
    const order = await signedPendingOrder();

    const result = await syncPendingOrder(order, makeSource(createOrder, activeScope));

    expect(createOrder).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'blocked',
      attempts: 0,
      lastError: { code: 'PENDING_SCOPE_MISMATCH', retryable: false },
    });
  });

  it('sends a valid keyed HMAC entry unchanged', async () => {
    const key = 'cd'.repeat(32);
    mockGetSyncHmacKey.mockResolvedValue(key);
    const order = await signedPendingOrder({}, key);
    const createOrder = vi.fn().mockResolvedValue({ id: 'server-order-10' });

    const result = await syncPendingOrder(order, makeSource(createOrder));

    expect(createOrder).toHaveBeenCalledWith(request, {
      occurredAt: '2026-07-17T00:00:00.000Z',
      sourceScope: SCOPE,
    });
    expect(result).toMatchObject({ status: 'synced', requestHash: order.requestHash });
  });
});
