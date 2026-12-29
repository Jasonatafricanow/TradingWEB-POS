import * as SecureStore from 'expo-secure-store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api';
import type { CreateOrderInput, PendingOrderSourceScope } from '@/api/types';
import { useSettings } from '@/stores/settings';
import { migratePendingState, usePending, type PendingOrder } from '../pending';

const SCOPE: PendingOrderSourceScope = {
  serverUrl: 'https://example.test',
  storeId: 'store-1',
  pricingVersion: 'pricing-v1',
};

const source = vi.hoisted(() => ({
  createOrder: vi.fn(),
  getPendingOrderScope: vi.fn((): PendingOrderSourceScope | null => ({
    serverUrl: 'https://example.test',
    storeId: 'store-1',
    pricingVersion: 'pricing-v1',
  })),
}));

vi.mock('@/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api')>()),
  getDataSource: () => source,
}));

const input = (): CreateOrderInput => ({
  clientRef: 'pos-offline-001',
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
});

describe('pending order state machine', () => {
  beforeEach(() => {
    usePending.setState({ items: [], syncing: false });
    useSettings.setState({
      serverUrl: SCOPE.serverUrl,
      storeId: SCOPE.storeId,
      pricingVersion: SCOPE.pricingVersion,
    });
    source.createOrder.mockReset();
    source.getPendingOrderScope.mockReset().mockReturnValue(SCOPE);
  });

  it('creates a pending queue record with an immutable request, frozen sourceScope, and keyed HMAC-SHA256 at enqueue time', async () => {
    const request = input();
    const order = await usePending.getState().add(
      request,
      new ApiError('offline', 0, null, 'NETWORK', true),
    );

    expect(order).toMatchObject({
      status: 'pending',
      idempotencyKey: 'pos-offline-001',
      sourceScope: SCOPE,
      request,
      attempts: 0,
      lastAttemptAt: null,
      serverOrderId: null,
    });
    expect(order.requestHash).toMatch(/^hmac-[0-9a-f]{64}$/);
    expect(Object.isFrozen(order.sourceScope)).toBe(true);
    expect(order.request).not.toBe(request);
  });

  it('fails closed at enqueue time when store scope or SecureStore HMAC key is unavailable', async () => {
    useSettings.setState({ serverUrl: 'https://example.test', storeId: null, pricingVersion: null });
    await expect(
      usePending.getState().add(input(), new ApiError('offline', 0, null, 'NETWORK', true)),
    ).rejects.toMatchObject({ code: 'PENDING_SCOPE_REQUIRED' });
    expect(usePending.getState().items).toHaveLength(0);

    useSettings.setState({
      serverUrl: SCOPE.serverUrl,
      storeId: SCOPE.storeId,
      pricingVersion: SCOPE.pricingVersion,
    });
    vi.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('Keystore unavailable'));
    await expect(
      usePending.getState().add(input(), new ApiError('offline', 0, null, 'NETWORK', true)),
    ).rejects.toMatchObject({ code: 'PENDING_INTEGRITY_KEY_UNAVAILABLE' });
    expect(usePending.getState().items).toHaveLength(0);
  });

  it('resumes a persisted syncing record with its original idempotency key and sourceScope', async () => {
    const order = await usePending.getState().add(
      input(),
      new ApiError('offline', 0, null, 'NETWORK', true),
    );
    usePending.setState({ items: [{ ...order, status: 'syncing' }] });
    source.createOrder.mockResolvedValue({ id: 'server-order-1' });

    await expect(usePending.getState().syncAll()).resolves.toEqual({ ok: 1, fail: 0 });
    expect(source.createOrder).toHaveBeenCalledWith(order.request, {
      occurredAt: order.createdAt,
      sourceScope: SCOPE,
    });
    expect(usePending.getState().items).toEqual([]);
  });

  it('resumes only the selected blocked 401 record after reauthentication', async () => {
    const selected = await usePending.getState().add(
      input(),
      new ApiError('expired', 401, null, 'AUTH_REQUIRED', false),
    );
    const other = await usePending.getState().add(
      { ...input(), clientRef: 'pos-offline-002' },
      new ApiError('expired', 401, null, 'AUTH_REQUIRED', false),
    );
    usePending.setState({ items: [{ ...selected, status: 'blocked' }, { ...other, status: 'blocked' }] });

    await usePending.getState().syncAll();
    expect(source.createOrder).not.toHaveBeenCalled();

    expect(usePending.getState().resumeAfterReauthentication(selected.id)).toBe(true);
    expect(usePending.getState().items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: selected.id,
        status: 'pending',
        idempotencyKey: selected.idempotencyKey,
        request: expect.objectContaining({ clientRef: selected.idempotencyKey }),
      }),
      expect.objectContaining({ id: other.id, status: 'blocked' }),
    ]));

    source.createOrder.mockResolvedValue({ id: 'server-order-401' });
    await expect(usePending.getState().syncAll()).resolves.toEqual({ ok: 1, fail: 0 });
    expect(source.createOrder).toHaveBeenCalledWith(selected.request, {
      occurredAt: selected.createdAt,
      sourceScope: SCOPE,
    });
    expect(source.createOrder).not.toHaveBeenCalledWith(other.request, expect.anything());
  });

  it('does not resume a different blocked 401 record', async () => {
    const order = await usePending.getState().add(
      input(),
      new ApiError('expired', 401, null, 'AUTH_REQUIRED', false),
    );
    usePending.setState({ items: [{ ...order, status: 'blocked' }] });

    expect(usePending.getState().resumeAfterReauthentication('other-pending-record')).toBe(false);
    expect(usePending.getState().items[0]).toMatchObject({
      id: order.id,
      status: 'blocked',
    });
  });

  it('refuses deletion while global or item sync is in flight and reports whether a record was removed', async () => {
    const order = await usePending.getState().add(
      input(),
      new ApiError('offline', 0, null, 'NETWORK', true),
    );

    usePending.setState({ syncing: true });
    expect(usePending.getState().remove(order.id)).toBe(false);
    expect(usePending.getState().items).toHaveLength(1);

    usePending.setState({ syncing: false, items: [{ ...order, status: 'syncing' }] });
    expect(usePending.getState().remove(order.id)).toBe(false);
    expect(usePending.getState().items).toHaveLength(1);

    usePending.setState({ items: [order] });
    expect(usePending.getState().remove(order.id)).toBe(true);
    expect(usePending.getState().remove(order.id)).toBe(false);
  });

  it('syncs only the selected pending record from a row retry', async () => {
    const selected = await usePending.getState().add(
      input(),
      new ApiError('offline', 0, null, 'NETWORK', true),
    );
    const other = await usePending.getState().add(
      { ...input(), clientRef: 'pos-offline-002' },
      new ApiError('offline', 0, null, 'NETWORK', true),
    );
    source.createOrder.mockResolvedValue({ id: 'server-order-selected' });

    await expect(usePending.getState().syncOne(selected.id)).resolves.toEqual({ ok: 1, fail: 0 });

    expect(source.createOrder).toHaveBeenCalledTimes(1);
    expect(source.createOrder).toHaveBeenCalledWith(selected.request, {
      occurredAt: selected.createdAt,
      sourceScope: SCOPE,
    });
    expect(usePending.getState().items).toEqual([other]);
  });

  it('retries a needs_reconcile sale only when a person asks, never in sync-all', async () => {
    const parked = await usePending.getState().add(input(), new ApiError('offline', 0, null, 'NETWORK', true));
    usePending.setState({ items: [{ ...parked, status: 'needs_reconcile' }] });
    source.createOrder.mockResolvedValue({ id: 'server-order-reconciled' });

    await expect(usePending.getState().syncAll()).resolves.toEqual({ ok: 0, fail: 0 });
    expect(source.createOrder).not.toHaveBeenCalled();

    await expect(usePending.getState().syncOne(parked.id)).resolves.toEqual({ ok: 1, fail: 0 });
    expect(usePending.getState().items).toEqual([]);
  });
});

describe('pending store v3/v4 migration', () => {
  const snapshot = (status: number, code: string) => ({ message: 'x', status, code, retryable: false, occurredAt: '2026-12-05T00:00:00Z' });
  const order = (id: string, status: number, code: string): PendingOrder => ({
    id, idempotencyKey: id, requestHash: 'h', sourceScope: null, request: { ...input(), clientRef: id }, status: 'blocked',
    createdAt: '2026-12-05T00:00:00Z', firstError: snapshot(status, code), lastError: snapshot(status, code),
    attempts: 1, lastAttemptAt: null, serverOrderId: null,
  });

  it('requeues oversold and wrong-cashier sales, parks other refusals, keeps 401/integrity/scope blocked', () => {
    const migrated = migratePendingState({ items: [
      order('oversold', 409, 'INSUFFICIENT_INVENTORY'),
      order('cashier', 403, 'OPERATOR_MISMATCH'),
      order('reauth', 401, 'AUTH_REQUIRED'),
      order('tampered', 0, 'PENDING_REQUEST_INTEGRITY'),
      order('scope', 0, 'PENDING_SCOPE_MISMATCH'),
      order('unknown', 0, 'SYNC_UNKNOWN_ERROR'),
      order('server', 500, 'INTERNAL'),
    ] }, 2);
    expect(migrated.items.map((item) => [item.id, item.status])).toEqual([
      ['oversold', 'pending'], ['cashier', 'pending'], ['reauth', 'blocked'], ['tampered', 'blocked'],
      ['scope', 'blocked'], ['unknown', 'needs_reconcile'], ['server', 'needs_reconcile'],
    ]);
  });

  it('chains v1 -> v4 for a legacy blocked item with explicit null sourceScope', () => {
    const migrated = migratePendingState({ items: [{
      id: 'legacy-1', input: { ...input(), clientRef: 'legacy-1' }, status: 'blocked', createdAt: '2026-11-01T00:00:00Z',
      lastError: { message: 'oversold', status: 409, code: 'INSUFFICIENT_INVENTORY', retryable: false, occurredAt: '2026-11-01T00:00:00Z' },
    }] }, 1);
    expect(migrated.items[0]).toMatchObject({
      id: 'legacy-1',
      idempotencyKey: 'legacy-1',
      status: 'pending',
      sourceScope: null,
      legacyPreV4: true,
    });
  });

  it('parks migrated v2/v3 legacy offline sales in needs_reconcile on sync without re-signing fnv1a- or overwriting lastError', async () => {
    const v2Oversold = {
      id: 'v2-oversold',
      idempotencyKey: 'v2-oversold',
      requestHash: 'fnv1a-deadbeef',
      request: { ...input(), clientRef: 'v2-oversold' },
      status: 'blocked',
      createdAt: '2026-12-05T00:00:00Z',
      firstError: snapshot(409, 'INSUFFICIENT_INVENTORY'),
      lastError: snapshot(409, 'INSUFFICIENT_INVENTORY'),
      attempts: 1,
      lastAttemptAt: null,
      serverOrderId: null,
    };
    const v3QueuedOffline = {
      id: 'v3-offline',
      idempotencyKey: 'v3-offline',
      requestHash: 'fnv1a-cafebabe',
      request: { ...input(), clientRef: 'v3-offline' },
      status: 'pending',
      createdAt: '2026-12-20T00:00:00Z',
      firstError: snapshot(0, 'NETWORK'),
      lastError: snapshot(0, 'NETWORK'),
      attempts: 0,
      lastAttemptAt: null,
      serverOrderId: null,
    };

    const fromV2 = migratePendingState({ items: [v2Oversold] }, 2);
    const fromV3 = migratePendingState({ items: [v3QueuedOffline] }, 3);
    usePending.setState({ items: [...fromV2.items, ...fromV3.items], syncing: false });

    const res = await usePending.getState().syncAll();
    expect(res).toEqual({ ok: 0, fail: 2 });
    // Security invariant (dc91f6e): never silently re-sign or replay unkeyed/unscoped pre-v4 entries
    expect(source.createOrder).not.toHaveBeenCalled();

    const [parkedV2, parkedV3] = usePending.getState().items;
    expect(parkedV2).toMatchObject({
      id: 'v2-oversold',
      status: 'needs_reconcile',
      legacyPreV4: true,
      lastError: { status: 409, code: 'INSUFFICIENT_INVENTORY' },
    });
    expect(parkedV3).toMatchObject({
      id: 'v3-offline',
      status: 'needs_reconcile',
      legacyPreV4: true,
      lastError: { status: 0, code: 'NETWORK' },
    });

    // Manual syncOne on a legacyPreV4 needs_reconcile entry remains a safe no-op
    await expect(usePending.getState().syncOne('v2-oversold')).resolves.toEqual({ ok: 0, fail: 0 });
    expect(source.createOrder).not.toHaveBeenCalled();
  });
});
