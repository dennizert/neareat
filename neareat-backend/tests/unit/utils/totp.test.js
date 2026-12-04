'use strict';

/**
 * TOTP çekirdeği (#546) — RFC 6238 Ek B test vektörleri + pencere + girdi normalleştirme.
 * Zaman enjekte edilir (`nowMs`), saat taklit edilmez.
 */

const totp = require('../../../src/utils/totp');

// RFC 6238 Ek B: SHA-1 anahtarı ASCII "12345678901234567890" (20 bayt).
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');
const RFC_VECTORS = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130'],
];

describe('RFC 6238 Ek B (SHA-1)', () => {
  it.each(RFC_VECTORS)('T=%s → 8 hane %s', (t, expected) => {
    expect(totp.totpAt(RFC_SECRET, t * 1000, { digits: 8 })).toBe(expected);
  });

  // 6 haneli karşılık: aynı HOTP değerinin mod 10^6'sı = 8 hanelinin son 6 hanesi.
  it.each(RFC_VECTORS)('T=%s → 6 haneli karşılığı doğrulanır', (t, expected8) => {
    const six = expected8.slice(-6);
    expect(totp.totpAt(RFC_SECRET, t * 1000)).toBe(six);
    expect(totp.verifyTotp(RFC_SECRET, six, { nowMs: t * 1000 })).toEqual({ ok: true, step: Math.floor(t / 30) });
  });
});

describe('doğrulama penceresi (±1 adım)', () => {
  const secret = totp.generateSecret();
  const now = 1_800_000_000_000;
  const step = totp.stepAt(now);
  const codeAt = (s) => totp.hotp(secret, s);

  it('mevcut, bir önceki ve bir sonraki adım kabul edilir', () => {
    expect(totp.verifyTotp(secret, codeAt(step), { nowMs: now })).toEqual({ ok: true, step });
    expect(totp.verifyTotp(secret, codeAt(step - 1), { nowMs: now })).toEqual({ ok: true, step: step - 1 });
    expect(totp.verifyTotp(secret, codeAt(step + 1), { nowMs: now })).toEqual({ ok: true, step: step + 1 });
  });

  it('±2 adım reddedilir', () => {
    expect(totp.verifyTotp(secret, codeAt(step - 2), { nowMs: now }).ok).toBe(false);
    expect(totp.verifyTotp(secret, codeAt(step + 2), { nowMs: now }).ok).toBe(false);
  });

  it('minStepExclusive: o adım ve öncesi denenmez (tekrar koruması)', () => {
    expect(totp.verifyTotp(secret, codeAt(step), { nowMs: now, minStepExclusive: step }).ok).toBe(false);
    expect(totp.verifyTotp(secret, codeAt(step - 1), { nowMs: now, minStepExclusive: step - 1 }).ok).toBe(false);
    expect(totp.verifyTotp(secret, codeAt(step + 1), { nowMs: now, minStepExclusive: step })).toEqual({ ok: true, step: step + 1 });
  });
});

describe('girdi normalleştirme — istisna fırlatmaz', () => {
  const secret = totp.generateSecret();
  const now = 1_800_000_000_000;
  const code = totp.totpAt(secret, now);

  it('boşluklar temizlenir', () => {
    expect(totp.verifyTotp(secret, ` ${code.slice(0, 3)} ${code.slice(3)} `, { nowMs: now }).ok).toBe(true);
  });

  it.each([['12345'], ['1234567'], ['12a456'], [''], [null], [undefined], [{}], [[]], ['１２３４５６']])(
    '%p → format hatası', (input) => {
      expect(() => totp.verifyTotp(secret, input, { nowMs: now })).not.toThrow();
      expect(totp.verifyTotp(secret, input, { nowMs: now })).toEqual({ ok: false, reason: 'format' });
    },
  );
});

describe('base32 + otpauth URI', () => {
  it('base32 gidiş-dönüş', () => {
    const secret = totp.generateSecret();
    expect(totp.base32Decode(totp.base32Encode(secret)).equals(secret)).toBe(true);
    expect(totp.base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI'); // RFC 4648 §10
  });

  it('URI: issuer Eatlas, hesap = e-posta, SHA1/6/30', () => {
    const secret = totp.generateSecret();
    const uri = totp.buildOtpauthUri(secret, 'admin@eatlas.test');
    expect(uri.startsWith('otpauth://totp/Eatlas:admin%40eatlas.test?')).toBe(true);
    const params = new URL(uri).searchParams;
    expect(params.get('issuer')).toBe('Eatlas');
    expect(params.get('secret')).toBe(totp.base32Encode(secret));
    expect(params.get('digits')).toBe('6');
    expect(params.get('period')).toBe('30');
    expect(params.get('algorithm')).toBe('SHA1');
  });
});
