// HTTP 客户端：对齐 TradingWEB 的约定
//  - Authorization: Bearer <token>（auth-middleware）
//  - 业务校验错误 = HTTP 400 { error: string }（ValidationError）
//  - 其余非 2xx 抛 ApiError

import { parseTradingWebErrorEnvelope, translateApiErrorCode } from '@/i18n/core/api-errors';
import type { TradingWebErrorParamValue } from '@/i18n/core/api-errors';
import type { Locale } from '@/i18n';
import { normalizedServerOrigin } from '@/services/sourceIdentity';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
    readonly code = 'UNKNOWN',
    readonly retryable = false,
    readonly params: Readonly<Record<string, TradingWebErrorParamValue>> = {},
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** TradingWEB ValidationError（HTTP 400），message 可直接展示给收银员 */
export class ApiValidationError extends ApiError {
  constructor(
    message: string,
    body?: unknown,
    code = 'INVALID_REQUEST',
    params: Readonly<Record<string, TradingWebErrorParamValue>> = {},
    requestId?: string,
  ) {
    super(message, 400, body, code, false, params, requestId);
    this.name = 'ApiValidationError';
  }
}

export interface HttpConfig {
  baseUrl: string;
  token: string | null;
  /** 签发 account JWT 的规范化服务器 origin；与当前 baseUrl origin 不一致时拒绝附带 Authorization。 */
  tokenIssuerOrigin?: string | null;
  operatorSessionToken?: string | null;
  /** 签发 operator session 的规范化服务器 origin；与当前 baseUrl origin 不一致时拒绝附带 X-POS-Operator-Session。 */
  operatorSessionIssuerOrigin?: string | null;
  deviceId?: string | null;
}

export interface HttpOperatorSessionOverride {
  token: string;
  deviceId: string;
  issuerOrigin: string;
}

export interface HttpRequestOptions {
  method?: string;
  body?: unknown;
  timeoutMs?: number;
  /** 单次请求级操作员会话覆盖（用于店长临时审批/撤销），避免修改模块全局会话状态。 */
  operatorSessionOverride?: HttpOperatorSessionOverride;
}

function isDevRuntime(): boolean {
  return typeof __DEV__ !== 'undefined' && __DEV__ === true;
}

function resolveAllowedBaseUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new ApiError("未配置有效的服务器地址（设置 → 服务器地址）", 0, undefined, "SERVER_URL_REQUIRED");
  }

  const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "10.0.2.2"]);
  const isHttps = parsed.protocol === "https:";
  const isLocalDevHttp = isDevRuntime() && parsed.protocol === "http:" && localHosts.has(parsed.hostname);

  if (!isHttps && !isLocalDevHttp) {
    throw new ApiError(
      "服务器地址必须使用 HTTPS（本机开发地址除外）",
      0,
      undefined,
      "INSECURE_SERVER_URL",
    );
  }

  return baseUrl.replace(/\/+$/, "");
}

export class HttpClient {
  constructor(private getConfig: () => HttpConfig) {}

  async request<T>(
    path: string,
    opts: HttpRequestOptions = {}
  ): Promise<T> {
    const {
      baseUrl,
      token,
      tokenIssuerOrigin,
      operatorSessionToken,
      operatorSessionIssuerOrigin,
      deviceId,
    } = this.getConfig();
    if (!baseUrl) {
      throw new ApiError("未配置有效的服务器地址（设置 → 服务器地址）", 0, undefined, "SERVER_URL_REQUIRED");
    }
    const resolvedBaseUrl = resolveAllowedBaseUrl(baseUrl);
    const baseOrigin = normalizedServerOrigin(resolvedBaseUrl);
    if (!baseOrigin) {
      throw new ApiError("未配置有效的服务器地址（设置 → 服务器地址）", 0, undefined, "SERVER_URL_REQUIRED");
    }
    const url = resolvedBaseUrl + path;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15000);
    let res: Response;
    try {
      const resolvedTokenOrigin = normalizedServerOrigin(tokenIssuerOrigin);
      const attachAuth = Boolean(
        token
        && path !== '/api/auth/login'
        && resolvedTokenOrigin
        && resolvedTokenOrigin === baseOrigin,
      );

      const effectiveOperatorToken = opts.operatorSessionOverride?.token ?? operatorSessionToken ?? null;
      const effectiveDeviceId = opts.operatorSessionOverride?.deviceId ?? deviceId ?? null;
      const effectiveOperatorOrigin = normalizedServerOrigin(
        opts.operatorSessionOverride?.issuerOrigin ?? operatorSessionIssuerOrigin,
      );
      const operatorFreePaths = new Set([
        '/api/admin/pos/operator-sessions',
      ]);
      const includeOperator = path.startsWith('/api/admin/pos/')
        && !operatorFreePaths.has(path)
        && !path.startsWith('/api/admin/pos/bootstrap')
        && !path.startsWith('/api/admin/pos/catalog')
        && Boolean(
          effectiveOperatorToken
          && effectiveDeviceId
          && effectiveOperatorOrigin
          && effectiveOperatorOrigin === baseOrigin,
        );
      res = await fetch(url, {
        method: opts.method ?? 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(attachAuth ? { Authorization: `Bearer ${token}` } : {}),
          ...(includeOperator ? {
            'X-POS-Operator-Session': effectiveOperatorToken!,
            'X-POS-Device-ID': effectiveDeviceId!,
          } : {}),
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: controller.signal,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new ApiError(`网络请求失败: ${msg}`, 0, undefined, 'NETWORK_ERROR', true);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    if (!res.ok) {
      const parsed = parseTradingWebErrorEnvelope(json, res.status);
      const gatewayRetryable = [502, 503, 504].includes(res.status);
      const retryable = res.status >= 400 && res.status < 500
        ? false
        : gatewayRetryable || parsed.retryable;

      if (parsed.kind === 'legacy') {
        if (res.status === 400) throw new ApiValidationError(parsed.message, json, 'INVALID_REQUEST');
        throw new ApiError(parsed.message, res.status, json, 'LEGACY_ERROR', retryable);
      }

      const message = parsed.legacyMessage ?? parsed.code;
      if (res.status === 400) {
        throw new ApiValidationError(message, json, parsed.code, parsed.params, parsed.requestId);
      }
      throw new ApiError(
        message,
        res.status,
        json,
        parsed.code,
        retryable,
        parsed.params,
        parsed.requestId,
      );
    }
    return json as T;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>(path);
  }

  post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: 'POST', body });
  }

  patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PATCH', body });
  }
}

/** 端点未实现（404/405/501）：可选能力的降级判定，页面据此提示"需后端支持" */
export function isMissingEndpoint(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501);
}

export function isRetryableApiError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.retryable;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

export function localizedErrorMessage(error: unknown, locale: Locale): string {
  if (error instanceof ApiError) {
    if (error.code === 'LEGACY_ERROR') return error.message;
    return translateApiErrorCode(error.code, locale);
  }
  return translateApiErrorCode('UNEXPECTED_ERROR', locale);
}
