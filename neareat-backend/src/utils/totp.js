'use strict';

/**
 * TOTP (RFC 6238) / HOTP (RFC 4226) — admin 2FA çekirdeği (issue #546, ADR-001 #9).
 *
 * Neden kütüphane değil: ADR-001 #9 ve issue #546 "dış bağımlılık eklenmeden" diyor. Algoritma
 * `node:crypto` HMAC'i üzerine ~40 satır ve RFC 6238 Ek B test vektörleriyle doğrulanıyor
 * (tests/unit/utils/totp.test.js). Bağımlılık eklemek tedarik zinciri yüzeyini büyütür, kazanç
 * getirmez.
 *
 * Parametreler sabittir (Google Authenticator / Authy / 1Password uyumlu): SHA-1, 30 sn, 6 hane.
 * Doğrulama penceresi ±1 adım (saat kayması toleransı). TEKRAR (replay) koruması bu dosyada
 * DEĞİL, çağıranda: `verifyTotp` eşleşen adımı döner, çağıran o adımın `lastUsedStep`'ten
 * büyük olduğunu atomik olarak DB'de doğrular (services/adminMfaService.js).
 *
 * Saf modül: zaman `nowMs` parametresiyle enjekte edilir → testler saati taklit etmez.
 */

const crypto = require('crypto');

const STEP_SECONDS = 30;
const DIGITS = 6;
const WINDOW = 1;
const SECRET_BYTES = 20; // RFC 4226 önerisi: 160 bit
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 (dolgusuz) — otpauth URI'si ve elle girilen anahtar biçimi. */
function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** @returns {Buffer} geçersiz karakterde hata fırlatır. */
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Geçersiz base32 karakteri');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * HOTP (RFC 4226 §5.3). `digits` 6 veya 8 (RFC 6238 vektörleri 8 hanedir).
 * @param {Buffer} secret
 * @param {number} counter
 * @param {{ digits?: number, algorithm?: string }} [opts]
 * @returns {string} sıfırla doldurulmuş kod
 */
function hotp(secret, counter, { digits = DIGITS, algorithm = 'sha1' } = {}) {
  const msg = Buffer.alloc(8);
  // 2^53'e kadar güvenli: üst 32 bit + alt 32 bit.
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const mac = crypto.createHmac(algorithm, secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24)
    | (mac[offset + 1] << 16)
    | (mac[offset + 2] << 8)
    | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** Unix zamanından (ms) TOTP adımı. */
function stepAt(nowMs) {
  return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

/** @returns {string} `nowMs` anındaki kod (testler ve geliştirme için). */
function totpAt(secret, nowMs, opts) {
  return hotp(secret, stepAt(nowMs), opts);
}

/**
 * Kullanıcı girdisini normalleştirir: boşluklar atılır; 6 rakam değilse null.
 * İstisna FIRLATMAZ — çöp girdi yalnızca "geçersiz" sayılır.
 * @returns {string|null}
 */
function normalizeCode(input) {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  const s = String(input).replace(/\s+/g, '');
  return new RegExp(`^\\d{${DIGITS}}$`).test(s) ? s : null;
}

function safeEqual(a, b) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * Kodu ±WINDOW adım içinde doğrular. Tekrar koruması için `minStepExclusive` verilirse o adım
 * ve öncesi HİÇ denenmez (aynı kod / eski kod reddedilir).
 *
 * @param {Buffer} secret
 * @param {unknown} input kullanıcı girdisi
 * @param {{ nowMs?: number, minStepExclusive?: number|null }} [opts]
 * @returns {{ ok: true, step: number } | { ok: false, reason: 'format'|'mismatch' }}
 */
function verifyTotp(secret, input, { nowMs = Date.now(), minStepExclusive = null } = {}) {
  const code = normalizeCode(input);
  if (!code) return { ok: false, reason: 'format' };
  const current = stepAt(nowMs);
  let matched = null;
  // Bütün pencere denenir (erken çıkış yok): eşleşen adımın konumu yanıt süresinden okunmasın.
  for (let delta = -WINDOW; delta <= WINDOW; delta += 1) {
    const step = current + delta;
    if (minStepExclusive !== null && minStepExclusive !== undefined && step <= minStepExclusive) continue;
    if (safeEqual(hotp(secret, step), code) && matched === null) matched = step;
  }
  return matched === null ? { ok: false, reason: 'mismatch' } : { ok: true, step: matched };
}

function generateSecret() {
  return crypto.randomBytes(SECRET_BYTES);
}

/**
 * otpauth URI'si (Key Uri Format). Etiket "Eatlas:<e-posta>", issuer "Eatlas".
 * @param {Buffer} secret
 * @param {string} accountName
 */
function buildOtpauthUri(secret, accountName, issuer = 'Eatlas') {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const params = new URLSearchParams({
    secret: base32Encode(secret),
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

module.exports = {
  STEP_SECONDS,
  DIGITS,
  WINDOW,
  base32Encode,
  base32Decode,
  hotp,
  stepAt,
  totpAt,
  normalizeCode,
  verifyTotp,
  generateSecret,
  buildOtpauthUri,
};
