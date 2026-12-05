import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api';
import type { CreateOrderInput } from '@/api/types';
import { migratePendingState, usePending, type PendingOrder } from '../pending';

const source = vi.hoisted(() => ({ createOrder: vi.fn() }));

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
    source.createOrder.mockReset();
  });

  it('creates a pending queue record with an immutable checkout request', () => {
    const request = input();
    const order = usePending.getState().add(
      request,
      new ApiError('offline', 0, null, 'NETWORK', true),
    );

    expect(order).toMatchObject({
      status: 'pending',
      idempotencyKey: 'pos-offline-001',
      request,
      attempts: 0,
      lastAttemptAt: null,
      serverOrderId: null,
    });
    expect(order.request).not.toBe(request);
  });

  it('resumes a persisted syncing record with its original idempotency key', async () => {
    const order = usePending.getState().add(
      input(),
      new ApiError('offline', 0, null, 'NETWORK', true),
    );
    usePending.setState({ items: [{ ...order, status: 'syncing' }] });
    source.createOrder.mockResolvedValue({ id: 'server-order-1' });

    await expect(usePending.getState().syncAll()).resolves.toEqual({ ok: 1, fail: 0 });
    expect(source.createOrder).toHaveBeenCalledWith(order.request, { occurredAt: order.createdAt });
    expect(usePending.getState().items).toEqual([]);
  });

  it('resumes only the selected blocked 401 record after reauthentication', async () => {
    const selected = usePending.getState().add(
      input(),
      new ApiError('expired', 401, null, 'AUTH_REQUIRED', false),
    );
    const other = usePending.getState().add(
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
    expect(source.createOrder).toHaveBeenCalledWith(selected.request, { occurredAt: selected.createdAt });
    expect(source.createOrder).not.toHaveBeenCalledWith(other.request, { occurredAt: other.createdAt });
  });

  it('does not resume a different blocked 401 record', () => {
    const order = usePending.getState().add(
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

  it('refuses deletion while global or item sync is in flight and reports whether a record was removed', () => {
    const order = usePending.getState().add(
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
    const selected = usePending.getState().add(
      input(),
      new ApiError('offline', 0, null, 'NETWORK', true),
    );
    const other = usePending.getState().add(
      { ...input(), clientRef: 'pos-offline-002' },
      new ApiError('offline', 0, null, 'NETWORK', true),
    );
    source.createOrder.mockResolvedValue({ id: 'server-order-selected' });

    await expect(usePending.getState().syncOne(selected.id)).resolves.toEqual({ ok: 1, fail: 0 });

    expect(source.createOrder).toHaveBeenCalledTimes(1);
    expect(source.createOrder).toHaveBeenCalledWith(selected.request, { occurredAt: selected.createdAt });
    expect(usePending.getState().items).toEqual([other]);
  });

  it('retries a needs_reconcile sale only when a person asks, never in sync-all', async () => {
    const parked = usePending.getState().add(input(), new ApiError('offline', 0, null, 'NETWORK', true));
    usePending.setState({ items: [{ ...parked, status: 'needs_reconcile' }] });
    source.createOrder.mockResolvedValue({ id: 'server-order-reconciled' });

    await expect(usePending.getState().syncAll()).resolves.toEqual({ ok: 0, fail: 0 });
    expect(source.createOrder).not.toHaveBeenCalled();

    await expect(usePending.getState().syncOne(parked.id)).resolves.toEqual({ ok: 1, fail: 0 });
    expect(usePending.getState().items).toEqual([]);
  });
});

describe('pending store v3 migration', () => {
  const snapshot = (status: number, code: string) => ({ message: 'x', status, code, retryable: false, occurredAt: '2026-12-05T00:00:00Z' });
  const order = (id: string, status: number, code: string): PendingOrder => ({
    id, idempotencyKey: id, requestHash: 'h', request: { ...input(), clientRef: id }, status: 'blocked',
    createdAt: '2026-12-05T00:00:00Z', firstError: snapshot(status, code), lastError: snapshot(status, code),
    attempts: 1, lastAttemptAt: null, serverOrderId: null,
  });

  it('requeues oversold and wrong-cashier sales, parks other refusals, keeps 401/integrity blocked', () => {
    const migrated = migratePendingState({ items: [
      order('oversold', 409, 'INSUFFICIENT_INVENTORY'),
      order('cashier', 403, 'OPERATOR_MISMATCH'),
      order('reauth', 401, 'AUTH_REQUIRED'),
      order('tampered', 0, 'PENDING_REQUEST_INTEGRITY'),
      order('unknown', 0, 'SYNC_UNKNOWN_ERROR'),
      order('server', 500, 'INTERNAL'),
    ] }, 2);
    expect(migrated.items.map((item) => [item.id, item.status])).toEqual([
      ['oversold', 'pending'], ['cashier', 'pending'], ['reauth', 'blocked'], ['tampered', 'blocked'],
      ['unknown', 'needs_reconcile'], ['server', 'needs_reconcile'],
    ]);
  });

  it('chains v1 -> v3 for a legacy blocked item', () => {
    const migrated = migratePendingState({ items: [{
      id: 'legacy-1', input: { ...input(), clientRef: 'legacy-1' }, status: 'blocked', createdAt: '2026-11-01T00:00:00Z',
      lastError: { message: 'oversold', status: 409, code: 'INSUFFICIENT_INVENTORY', retryable: false, occurredAt: '2026-11-01T00:00:00Z' },
    }] }, 1);
    expect(migrated.items[0]).toMatchObject({ id: 'legacy-1', idempotencyKey: 'legacy-1', status: 'pending' });
  });
});
