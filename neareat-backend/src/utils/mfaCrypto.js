'use strict';

/**
 * Admin 2FA sırrının şifrelenmesi (issue #546, ADR-001 #9): AES-256-GCM, anahtar
 * `MFA_ENCRYPTION_KEY` (32 bayt; base64 ya da 64 karakter hex).
 *
 * Biçim: `v1:<iv base64url>:<tag base64url>:<şifreli metin base64url>`. IV her şifrelemede
 * rastgele (12 bayt) → aynı sır iki kez şifrelense de farklı değer çıkar. GCM etiketi
 * kurcalanmış değeri çözme sırasında REDDEDER (hata fırlatır).
 *
 * Anahtar yoksa ya da geçersizse `MfaNotConfiguredError` fırlatılır — sessizce şifresiz
 * saklamaya düşmek YOK. Üretimde `validateEnv` anahtarsız açılışı zaten engeller
 * (config/validateEnv.js `validateMfaEnv`); bu, geliştirme/test için ikinci savunma hattıdır.
 *
 * Anahtar her çağrıda env'den okunur (modül yüklenirken dondurulmaz) → testler env'i değiştirebilir.
 */

const crypto = require('crypto');

const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

class MfaNotConfiguredError extends Error {
  constructor() {
    super('MFA_ENCRYPTION_KEY tanımlı değil ya da 32 bayta çözülemiyor');
    this.name = 'MfaNotConfiguredError';
    this.code = 'MFA_NOT_CONFIGURED';
  }
}

/**
 * Env değerini 32 baytlık anahtara çözer. Kabul: 64 karakter hex ya da 32 bayta çözülen base64
 * (`openssl rand -base64 32`). Diğer her şey null.
 * @returns {Buffer|null}
 */
function parseKey(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v) return null;
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, 'hex');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return null;
  const buf = Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return buf.length === KEY_BYTES ? buf : null;
}

function getMfaKey(env = process.env) {
  return parseKey(env.MFA_ENCRYPTION_KEY);
}

function isMfaConfigured(env = process.env) {
  return getMfaKey(env) !== null;
}

function requireKey() {
  const key = getMfaKey();
  if (!key) throw new MfaNotConfiguredError();
  return key;
}

/** @param {Buffer} plain @returns {string} */
function encryptSecret(plain) {
  const key = requireKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join(':');
}

/**
 * @param {string} encoded
 * @returns {Buffer} kurcalanmış/yanlış anahtarla şifrelenmiş değerde hata fırlatır.
 */
function decryptSecret(encoded) {
  const key = requireKey();
  const parts = String(encoded).split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error('Şifreli sır biçimi tanınmıyor');
  const [, ivB64, tagB64, ctB64] = parts;
  const tag = Buffer.from(tagB64, 'base64url');
  // Etiket uzunluğu sabit 16 bayt: kısaltılmış (ör. 4 baytlık) etiket kabul edilmez.
  if (tag.length !== TAG_BYTES) throw new Error('Şifreli sır etiketi geçersiz');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'), { authTagLength: TAG_BYTES });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64url')), decipher.final()]);
}

module.exports = {
  KEY_BYTES,
  MfaNotConfiguredError,
  parseKey,
  getMfaKey,
  isMfaConfigured,
  encryptSecret,
  decryptSecret,
};
