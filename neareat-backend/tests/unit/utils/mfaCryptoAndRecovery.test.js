'use strict';

/** #546 — sır şifreleme (AES-256-GCM) ve kurtarma kodu yardımcıları. */

const crypto = require('crypto');
const mfaCrypto = require('../../../src/utils/mfaCrypto');
const rc = require('../../../src/utils/recoveryCodes');

const ORIGINAL = process.env.MFA_ENCRYPTION_KEY;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.MFA_ENCRYPTION_KEY;
  else process.env.MFA_ENCRYPTION_KEY = ORIGINAL;
});

describe('mfaCrypto', () => {
  beforeEach(() => { process.env.MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64'); });

  it('gidiş-dönüş; şifreli değer sırrı düz metin içermez', () => {
    const secret = crypto.randomBytes(20);
    const enc = mfaCrypto.encryptSecret(secret);
    expect(mfaCrypto.decryptSecret(enc).equals(secret)).toBe(true);
    expect(enc).not.toContain(secret.toString('base64'));
    expect(enc).not.toContain(secret.toString('hex'));
    expect(enc.startsWith('v1:')).toBe(true);
  });

  it('her şifreleme farklı değer üretir (rastgele IV)', () => {
    const secret = crypto.randomBytes(20);
    expect(mfaCrypto.encryptSecret(secret)).not.toBe(mfaCrypto.encryptSecret(secret));
  });

  it('kurcalanmış şifreli değer çözülürken hata verir', () => {
    const enc = mfaCrypto.encryptSecret(crypto.randomBytes(20));
    const parts = enc.split(':');
    const ct = Buffer.from(parts[3], 'base64url');
    ct[0] ^= 0x01;
    parts[3] = ct.toString('base64url');
    expect(() => mfaCrypto.decryptSecret(parts.join(':'))).toThrow();
    expect(() => mfaCrypto.decryptSecret('bozuk')).toThrow();
  });

  it('kısaltılmış GCM etiketi (ör. 4 bayt) reddedilir; etiket 16 bayt', () => {
    const enc = mfaCrypto.encryptSecret(crypto.randomBytes(20));
    const parts = enc.split(':');
    expect(Buffer.from(parts[2], 'base64url')).toHaveLength(16);
    parts[2] = Buffer.from(parts[2], 'base64url').subarray(0, 4).toString('base64url');
    expect(() => mfaCrypto.decryptSecret(parts.join(':'))).toThrow();
  });

  it('başka anahtarla şifrelenmiş değer çözülemez', () => {
    const enc = mfaCrypto.encryptSecret(crypto.randomBytes(20));
    process.env.MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    expect(() => mfaCrypto.decryptSecret(enc)).toThrow();
  });

  it('anahtar yoksa ayırt edilebilir MFA_NOT_CONFIGURED (şifresiz saklama yok)', () => {
    delete process.env.MFA_ENCRYPTION_KEY;
    expect(mfaCrypto.isMfaConfigured()).toBe(false);
    let err;
    try { mfaCrypto.encryptSecret(Buffer.from('x')); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(mfaCrypto.MfaNotConfiguredError);
    expect(err.code).toBe('MFA_NOT_CONFIGURED');
  });

  it('parseKey: 32 baytlık base64/hex kabul, diğerleri red', () => {
    expect(mfaCrypto.parseKey(crypto.randomBytes(32).toString('base64'))).toHaveLength(32);
    expect(mfaCrypto.parseKey(crypto.randomBytes(32).toString('hex'))).toHaveLength(32);
    expect(mfaCrypto.parseKey(crypto.randomBytes(32).toString('base64url'))).toHaveLength(32);
    expect(mfaCrypto.parseKey(crypto.randomBytes(16).toString('base64'))).toBeNull();
    expect(mfaCrypto.parseKey('kisa')).toBeNull();
    expect(mfaCrypto.parseKey('')).toBeNull();
    expect(mfaCrypto.parseKey(undefined)).toBeNull();
  });
});

describe('recoveryCodes', () => {
  it('10 benzersiz kod, XXXXX-XXXXX biçiminde', () => {
    const codes = rc.generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  });

  it('karşılaştırma büyük/küçük harf, tire ve boşluk duyarsız', () => {
    const [code] = rc.generateRecoveryCodes(1);
    const h = rc.hashRecoveryCode(code);
    expect(rc.hashRecoveryCode(code.toLowerCase())).toBe(h);
    expect(rc.hashRecoveryCode(code.replace('-', ''))).toBe(h);
    expect(rc.hashRecoveryCode(` ${code.slice(0, 5)} - ${code.slice(6)} `)).toBe(h);
  });

  it('hash düz kodu içermez; geçersiz girdi null (istisna yok)', () => {
    const [code] = rc.generateRecoveryCodes(1);
    expect(rc.hashRecoveryCode(code)).not.toContain(code.replace('-', ''));
    expect(rc.hashRecoveryCode('kısa')).toBeNull();
    expect(rc.hashRecoveryCode(null)).toBeNull();
    expect(rc.hashRecoveryCode('AAAAA-AAAA0')).toBeNull(); // 0 alfabede yok
  });
});
