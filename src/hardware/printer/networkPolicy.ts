/** 默认放行的 RAW ESC/POS 打印端口（拒绝 SSH/HTTP/数据库等任意内网探测端口） */
export const SAFE_PRINTER_PORTS = new Set<number>([9100, 9101, 9102]);

export type NetworkPrinterValidationResult =
  | { ok: true; host: string; port: number }
  | { ok: false; code: 'INVALID_HOST' | 'INVALID_PORT'; reason: string };

function isPrivateLanIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const parts = [match[1], match[2], match[3], match[4]];
  // Reject leading zeros (e.g. 010.0.0.1) to prevent octal IP interpretation.
  if (parts.some((part) => part.length > 1 && part.startsWith('0'))) return false;
  const [a, b, c, d] = parts.map((part) => Number(part));
  if ([a, b, c, d].some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  if (a === 10) {
    if ((b === 0 && c === 0 && d === 0) || (b === 255 && c === 255 && d === 255)) return false;
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    if ((b === 16 && c === 0 && d === 0) || (b === 31 && c === 255 && d === 255)) return false;
    return true;
  }
  if (a === 192 && b === 168) {
    if ((c === 0 && d === 0) || (c === 255 && d === 255)) return false;
    return true;
  }
  return false;
}

export function validateNetworkPrinterTarget(
  host: string,
  port: number,
  options: { allowCustomPort?: boolean } = {},
): NetworkPrinterValidationResult {
  const trimmedHost = (host ?? '').trim();
  if (!isPrivateLanIpv4(trimmedHost)) {
    return {
      ok: false,
      code: 'INVALID_HOST',
      reason: '网口打印机 IP 必须为私网局域网 IPv4（10.x / 172.16-31.x / 192.168.x）',
    };
  }
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      code: 'INVALID_PORT',
      reason: '打印机端口无效（需 1-65535）',
    };
  }
  if (options.allowCustomPort) {
    if (port < 1024) {
      return {
        ok: false,
        code: 'INVALID_PORT',
        reason: '自定义打印机端口不能使用特权端口（< 1024）',
      };
    }
  } else if (!SAFE_PRINTER_PORTS.has(port)) {
    return {
      ok: false,
      code: 'INVALID_PORT',
      reason: '仅允许安全打印端口（9100-9102），如需其他端口请先在硬件设置中显式启用',
    };
  }
  return { ok: true, host: trimmedHost, port };
}
