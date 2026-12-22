import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  HttpClient,
  isRetryableApiError,
  localizedErrorMessage,
} from '../client';

function client(): HttpClient {
  return new HttpClient(() => ({
    baseUrl: 'https://example.test',
    token: 'jwt',
    tokenIssuerOrigin: 'https://example.test',
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('fetch', vi.fn());
});

describe('HttpClient POS errors', () => {
  it('parses stable error codes and keeps business conflicts non-retryable', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      error: {
        code: 'PRICING_CHANGED',
        params: { authoritative_total: '18.00', currency: 'USD' },
        request_id: 'req-price',
        retryable: false,
      },
    }), { status: 409 }));

    const error = await client().get('/api/admin/pos/catalog').catch((caught) => caught);
    expect(error).toMatchObject({
      code: 'PRICING_CHANGED',
      status: 409,
      retryable: false,
      params: { authoritative_total: '18.00', currency: 'USD' },
      requestId: 'req-price',
    });
    expect(isRetryableApiError(error)).toBe(false);
  });

  it('fails closed for an unknown 4xx code even when the envelope says retryable', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      error: { code: 'SOMETHING_NEW', retryable: true },
    }), { status: 409 }));

    const error = await client().get('/api/admin/pos/catalog').catch((caught) => caught);
    expect(error).toMatchObject({
      code: 'UNEXPECTED_ERROR',
      status: 409,
      retryable: false,
      params: {},
    });
  });

  it.each([502, 503, 504])('always treats gateway status %s as retryable', async (status) => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      error: { code: 'UPSTREAM_ERROR', message: 'Unavailable', retryable: false },
    }), { status }));

    const error = await client().get('/api/admin/pos/catalog').catch((caught) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(isRetryableApiError(error)).toBe(true);
  });

  it('marks transport failures retryable', async () => {
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(new Error('offline'));
    const error = await client().get('/api/admin/pos/catalog').catch((caught) => caught);
    expect(error).toMatchObject({ code: 'NETWORK_ERROR', status: 0, retryable: true });
  });

  it.each([500, 501])('respects a known coded retryable envelope for status %s', async (status) => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      error: { code: 'INTERNAL_ERROR', retryable: true },
    }), { status }));

    const error = await client().get('/api/admin/pos/catalog').catch((caught) => caught);
    expect(error).toMatchObject({ code: 'INTERNAL_ERROR', status, retryable: true });
    expect(isRetryableApiError(error)).toBe(true);
  });

  it('localizes coded errors while keeping legacy text compatibility-only', () => {
    expect(
      localizedErrorMessage(
        new ApiError('Pricing changed', 409, null, 'PRICING_CHANGED', false),
        'pt',
      ),
    ).toContain('preços');
    expect(
      localizedErrorMessage(
        new ApiError('temporary legacy message', 400, null, 'LEGACY_ERROR', false),
        'zh',
      ),
    ).toBe('temporary legacy message');
    expect(localizedErrorMessage(new Error('password=secret'), 'en')).toBe(
      'Something went wrong. Please try again.',
    );
  });
});

describe('HttpClient P1-23 token origin binding and plain-HTTP gating', () => {
  it('attaches Authorization and X-POS-Operator-Session only when issuer origins match baseUrl origin', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const matching = new HttpClient(() => ({
      baseUrl: 'HTTPS://EXAMPLE.TEST:443/',
      token: 'acct-jwt',
      tokenIssuerOrigin: 'https://example.test',
      operatorSessionToken: 'op-token',
      operatorSessionIssuerOrigin: 'https://example.test',
      deviceId: 'dev-1',
    }));

    await matching.get('/api/admin/pos/orders');

    const headers = vi.mocked(globalThis.fetch).mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer acct-jwt');
    expect(headers['X-POS-Operator-Session']).toBe('op-token');
    expect(headers['X-POS-Device-ID']).toBe('dev-1');
  });

  it('refuses to attach Authorization or X-POS-Operator-Session when baseUrl origin differs from issuer origin', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const mismatched = new HttpClient(() => ({
      baseUrl: 'https://attacker.example.test',
      token: 'acct-jwt',
      tokenIssuerOrigin: 'https://trusted.example.test',
      operatorSessionToken: 'op-token',
      operatorSessionIssuerOrigin: 'https://trusted.example.test',
      deviceId: 'dev-1',
    }));

    await mismatched.get('/api/admin/pos/orders');

    const headers = vi.mocked(globalThis.fetch).mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers['X-POS-Operator-Session']).toBeUndefined();
    expect(headers['X-POS-Device-ID']).toBeUndefined();
  });

  it('refuses to attach unbound tokens when issuer origin is missing or null', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const unbound = new HttpClient(() => ({
      baseUrl: 'https://example.test',
      token: 'acct-jwt',
      tokenIssuerOrigin: null,
      operatorSessionToken: 'op-token',
      operatorSessionIssuerOrigin: null,
      deviceId: 'dev-1',
    }));

    await unbound.get('/api/admin/pos/orders');

    const headers = vi.mocked(globalThis.fetch).mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers['X-POS-Operator-Session']).toBeUndefined();
  });

  it('supports scoped operatorSessionOverride and still enforces origin matching', async () => {
    vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const http = new HttpClient(() => ({
      baseUrl: 'https://example.test',
      token: 'acct-jwt',
      tokenIssuerOrigin: 'https://example.test',
      operatorSessionToken: 'clerk-token',
      operatorSessionIssuerOrigin: 'https://example.test',
      deviceId: 'dev-1',
    }));

    await http.request('/api/admin/pos/approvals', {
      method: 'POST',
      body: {},
      operatorSessionOverride: {
        token: 'manager-token',
        deviceId: 'dev-1',
        issuerOrigin: 'https://example.test',
      },
    });
    await http.request('/api/admin/pos/approvals', {
      method: 'POST',
      body: {},
      operatorSessionOverride: {
        token: 'manager-token',
        deviceId: 'dev-1',
        issuerOrigin: 'https://other.example.test',
      },
    });

    const firstHeaders = vi.mocked(globalThis.fetch).mock.calls[0][1]?.headers as Record<string, string>;
    const secondHeaders = vi.mocked(globalThis.fetch).mock.calls[1][1]?.headers as Record<string, string>;
    expect(firstHeaders['X-POS-Operator-Session']).toBe('manager-token');
    expect(secondHeaders['X-POS-Operator-Session']).toBeUndefined();
  });

  it.each([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://[::1]:3000',
    'http://10.0.2.2:3000',
  ])('rejects plain-HTTP %s when __DEV__ is false/production', async (url) => {
    vi.stubGlobal('__DEV__', false);
    const http = new HttpClient(() => ({ baseUrl: url, token: null }));

    await expect(http.get('/api/products?limit=1')).rejects.toMatchObject({
      code: 'INSECURE_SERVER_URL',
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each([
    'http://localhost:3000',
    'http://10.0.2.2:3000',
  ])('allows plain-HTTP local dev %s only when __DEV__ is true', async (url) => {
    vi.stubGlobal('__DEV__', true);
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const http = new HttpClient(() => ({ baseUrl: url, token: null }));

    await expect(http.get('/api/products?limit=1')).resolves.toEqual({ ok: true });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('still rejects plain-HTTP non-local hosts even when __DEV__ is true', async () => {
    vi.stubGlobal('__DEV__', true);
    const http = new HttpClient(() => ({ baseUrl: 'http://192.168.1.50:3000', token: null }));

    await expect(http.get('/api/products?limit=1')).rejects.toMatchObject({
      code: 'INSECURE_SERVER_URL',
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
