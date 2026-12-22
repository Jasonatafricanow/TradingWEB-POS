import { describe, expect, it, vi } from 'vitest';

import { HttpClient } from '../../client';
import { TradingWebDataSource } from '../tradingweb';
import { IDS } from '@/test/fixtures/pos';
import type { CreateOrderInput, OfflineReplay } from '@/api/types';

// TradingWEB ADR-0001: only a queued offline sale is sent with origin=offline_replay.

const VALID_SCOPE = {
  serverUrl: 'https://example.test',
  storeId: IDS.store,
  pricingVersion: 'pricing-v1',
} as const;

function source(): TradingWebDataSource {
  return new TradingWebDataSource(
    new HttpClient(() => ({
      baseUrl: 'https://example.test',
      token: 'account-token',
      tokenIssuerOrigin: 'https://example.test',
      operatorSessionToken: 'operator-token',
      operatorSessionIssuerOrigin: 'https://example.test',
      deviceId: 'device-1',
    })),
    () => ({ storeId: IDS.store, pricingVersion: 'pricing-v1' }),
    () => ({ serverUrl: 'https://example.test', storeId: IDS.store, operatorId: IDS.staff, deviceId: 'device-1' }),
  );
}

const sale: CreateOrderInput = {
  clientRef: 'checkout-offline-1', staffId: IDS.staff, staffName: 'Staff', customerId: null, customerName: null, note: null,
  currency: 'USD', discount: null, subtotalCents: 1000, discountCents: 0, taxCents: 0, totalCents: 1000,
  items: [{ productId: IDS.product, variantId: null, name: 'Product', variantLabel: null, sku: 'SKU', unitPriceCents: 1000, qty: 1, deliveryMethod: 'in_store' }],
  payments: [{ method: 'cash', label: 'Cash', amountCents: 1000 }],
};

async function sentBody(replay?: OfflineReplay): Promise<Record<string, unknown>> {
  const fetchMock = vi.mocked(globalThis.fetch).mockRejectedValue(new TypeError('stop after capture'));
  await source().createOrder(sale, replay).catch(() => undefined);
  const [, init] = fetchMock.mock.calls.at(-1)!;
  return JSON.parse(String((init as RequestInit).body));
}

describe('offline replay request', () => {
  it('a live counter checkout carries no origin', async () => {
    const body = await sentBody();
    expect(body).not.toHaveProperty('origin');
    expect(body).not.toHaveProperty('occurred_at');
  });

  it('a queued offline sale is sent as offline_replay with its sale time', async () => {
    const body = await sentBody({ occurredAt: '2026-12-05T08:00:00.000Z', sourceScope: VALID_SCOPE });
    expect(body).toMatchObject({ idempotency_key: 'checkout-offline-1', origin: 'offline_replay', occurred_at: '2026-12-05T08:00:00.000Z' });
  });

  it('falls back once to the plain request when an older server rejects the new fields', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: {
        code: 'CHECKOUT_REQUEST_INVALID', message: "request: Unrecognized key(s) in object: 'origin', 'occurred_at'", retryable: false,
      } }), { status: 400, headers: { 'Content-Type': 'application/json' } }))
      .mockRejectedValueOnce(new TypeError('stop after capture'));
    await source().createOrder(sale, { occurredAt: '2026-12-05T08:00:00.000Z', sourceScope: VALID_SCOPE }).catch(() => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    expect(second).not.toHaveProperty('origin');
    expect(second.idempotency_key).toBe('checkout-offline-1');
  });

  it('does not fall back when a new server rejects a malformed occurred_at', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: {
        code: 'CHECKOUT_REQUEST_INVALID', message: 'occurred_at: Invalid datetime', retryable: false,
      } }), { status: 400, headers: { 'Content-Type': 'application/json' } }));
    await expect(source().createOrder(sale, { occurredAt: 'not-a-date', sourceScope: VALID_SCOPE })).rejects.toMatchObject({ code: 'CHECKOUT_REQUEST_INVALID' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing sourceScope', undefined],
    ['mismatched storeId', { ...VALID_SCOPE, storeId: '99999999-9999-4999-8999-999999999999' }],
    ['mismatched serverUrl', { ...VALID_SCOPE, serverUrl: 'https://other.example.test' }],
    ['mismatched pricingVersion', { ...VALID_SCOPE, pricingVersion: 'pricing-v2' }],
  ])('rejects offline replay with %s before calling fetch', async (_label, scope) => {
    const fetchMock = vi.mocked(globalThis.fetch);
    await expect(
      source().createOrder(sale, { occurredAt: '2026-12-05T08:00:00.000Z', sourceScope: scope }),
    ).rejects.toMatchObject({ code: 'PENDING_SCOPE_MISMATCH', retryable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
