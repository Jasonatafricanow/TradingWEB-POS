import { describe, expect, it } from 'vitest';
import { encodeGbk } from '../printer/encoders/gbk';
import { utf8Encode } from '../printer/encoders/utf8';
import { EscPosEncoder, sanitizeEscPosText } from '../printer/escpos/EscPosEncoder';
import { validateNetworkPrinterTarget } from '../printer/networkPolicy';

describe('printer encoders', () => {
  it('encodes ASCII as UTF-8 bytes', () => {
    expect(Array.from(utf8Encode('A'))).toEqual([65]);
  });

  it('encodes Chinese text as GBK bytes', () => {
    expect(Array.from(encodeGbk('中文'))).toEqual([0xd6, 0xd0, 0xce, 0xc4]);
  });
});

describe('EscPosEncoder P2-23 control byte sanitization', () => {
  it('strips C0, DEL, and C1 controls from text() so fields cannot inject ESC p cash-drawer commands', () => {
    // Note: \xfa is U+00FA ('ú', valid printable Latin-1/Portuguese letter) and must be preserved;
    // \x1b, \x00, \x19, \x1d, \x7f, \u009b are C0/DEL/C1 controls and must be stripped.
    const payload = 'Coffee\x1bp\x00\x19\xfa\x1dV\x42\x00\x7f\u009b31m中文';
    expect(sanitizeEscPosText(payload)).toBe('CoffeepúVB31m中文');

    for (const charset of ['utf8', 'gbk'] as const) {
      const enc = new EscPosEncoder({ charset, widthCols: 32 });
      enc.text(payload);
      const bytes = Array.from(enc.encode());
      // Must NOT contain ESC (0x1B), GS (0x1D), NUL (0x00), or DEL (0x7F)
      expect(bytes.some((b) => b < 0x20 || b === 0x7f)).toBe(false);
      // Must still preserve valid Chinese text bytes
      const expectedZh = Array.from(charset === 'gbk' ? encodeGbk('中文') : utf8Encode('中文'));
      expect(bytes.slice(-expectedZh.length)).toEqual(expectedZh);
    }
  });

  it('preserves intentional encoder layout bytes (LF in line() and ESC p in cashDrawer())', () => {
    const enc = new EscPosEncoder({ charset: 'utf8', widthCols: 32 });
    enc.line('Hello\x1bp\x00').cashDrawer();
    const bytes = Array.from(enc.encode());
    // "Hellop" + LF (0x0a) + ESC p 0 25 250
    expect(bytes).toEqual([
      0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x70, 0x0a,
      0x1b, 0x70, 0x00, 0x19, 0xfa,
    ]);
  });
});

describe('NetworkTransport P2-22 LAN IP & port validation', () => {
  it.each([
    ['192.168.1.100', 9100, false],
    ['10.0.0.50', 9101, false],
    ['172.16.10.5', 9102, false],
    ['192.168.1.100', 8080, true],
  ])('allows private LAN printer %s:%i (allowCustomPort=%s)', (host, port, allowCustomPort) => {
    expect(validateNetworkPrinterTarget(host, port, { allowCustomPort })).toEqual({
      ok: true,
      host,
      port,
    });
  });

  it.each([
    ['127.0.0.1', 9100, false, 'INVALID_HOST'],
    ['169.254.169.254', 9100, false, 'INVALID_HOST'],
    ['8.8.8.8', 9100, false, 'INVALID_HOST'],
    ['172.32.0.1', 9100, false, 'INVALID_HOST'],
    ['010.0.0.1', 9100, false, 'INVALID_HOST'],
    ['printer.local', 9100, false, 'INVALID_HOST'],
    ['::1', 9100, false, 'INVALID_HOST'],
    ['192.168.1.100', 22, false, 'INVALID_PORT'],
    ['192.168.1.100', 80, false, 'INVALID_PORT'],
    ['192.168.1.100', 6379, false, 'INVALID_PORT'],
    ['192.168.1.100', 8080, false, 'INVALID_PORT'],
    ['192.168.1.100', 22, true, 'INVALID_PORT'],
  ])('rejects unsafe network printer target %s:%i (allowCustomPort=%s)', (host, port, allowCustomPort, code) => {
    expect(validateNetworkPrinterTarget(host, port, { allowCustomPort })).toMatchObject({
      ok: false,
      code,
    });
  });
});
