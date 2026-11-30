'use strict';

/**
 * E-posta bazlı başarısız giriş sayacı (#534 düzeltme turu, madde 4).
 *
 * IP bazlı `authLimiter` IP rotasyonuyla aşılabilir; bu sayaç aynı HESABA yönelik deneme
 * sayısını sınırlar. `adminService.adminLogin` desenine benzer, ama anahtar yalnızca e-postadır
 * (IP'yi katmak, dağıtık parola denemesini yakalamazdı). Bedeli: biri bilerek yanlış şifre
 * girerek bir hesabı `LOGIN_FAIL_LOCK_SECONDS` boyunca kilitleyebilir — süre kısa tutulur ve
 * şifre sıfırlama akışı açık kalır.
 *
 * Mobil `POST /api/auth/login/email` ve web `POST /api/auth/web/login` birlikte kullanır:
 * iki yol aynı sayacı paylaşır, biri diğerini atlatmak için kullanılamaz.
 *
 * Redis yoksa (cacheGet null / cacheSet sessiz) sayaç hiç artmaz → mevcut davranış (fail-open).
 * Sayaç var olmayan e-postalar için de tutulur: kilit yanıtı hesabın varlığını sızdırmaz.
 */

const { getRedis, cacheGet, cacheSet, cacheDel } = require('./redis');

function readInt(name, fallback) {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function getLoginFailConfig() {
  return {
    maxFails: readInt('LOGIN_FAIL_MAX', 10),
    lockSeconds: readInt('LOGIN_FAIL_LOCK_SECONDS', 15 * 60),
  };
}

function failKey(email) {
  return `login-fail:${String(email).trim().toLowerCase()}`;
}

// Sayaç her koşulda fail-open: Redis/önbellek katmanındaki bir hata girişi asla bozmamalı.
async function safe(fn, fallback) {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

/** Hesap şu an kilitli mi? */
async function isLoginLocked(email) {
  return safe(async () => {
    const fails = Number(await cacheGet(failKey(email))) || 0;
    return fails >= getLoginFailConfig().maxFails;
  }, false);
}

/** Başarısız denemeyi sayar (pencere her denemede yenilenir). @returns yeni sayı (hata: 0) */
async function registerLoginFailure(email) {
  return safe(async () => {
    const key = failKey(email);
    const fails = (Number(await cacheGet(key)) || 0) + 1;
    await cacheSet(key, fails, getLoginFailConfig().lockSeconds);
    return fails;
  }, 0);
}

/** Başarılı girişte sayacı sıfırlar. */
async function clearLoginFailures(email) {
  await safe(() => cacheDel(failKey(email)), undefined);
}

/**
 * Hesabı hemen kilitler (#548): 2FA adımında hesap başına hata eşiği aşılınca şifre girişi de
 * `LOGIN_FAIL_LOCK_SECONDS` boyunca kapanır.
 */
async function lockAccount(email) {
  await safe(() => cacheSet(failKey(email), getLoginFailConfig().maxFails, getLoginFailConfig().lockSeconds), undefined);
}

// ─── 2FA hata sayacı (#548) ─────────────────────────────────────────────────────
// Hesap başına, şifre sayacından AYRI: başarılı şifre girişi şifre sayacını sıfırlar; 2FA
// sayacı aynı anahtarda kalsaydı saldırgan (şifreyi bilen) her 4 hatada yeniden giriş yapıp
// 2FA'yı sınırsız deneyebilirdi. Bu sayacı yalnızca başarılı 2FA sıfırlar.
//
// Sayım Redis INCR ile atomiktir (paralel istekler sayacı atlatamaz). Redis erişilemezse süreç
// içi yedek sayaç kullanılır (fail-CLOSED eğilimli; aiRateLimit S14-B5 ile aynı yaklaşım) —
// para/2FA gibi güvenlik kapılarında "Redis yok → sınır yok" kabul edilmez.

const memoryMfaFails = new Map(); // key → { count, expiresAt }

function mfaFailKey(userId) {
  return `mfa-fail:${userId}`;
}

function getMfaFailConfig() {
  return {
    maxFails: readInt('MFA_FAIL_MAX', 10),
    windowSeconds: readInt('MFA_FAIL_WINDOW_SECONDS', 15 * 60),
  };
}

function memoryIncr(key, windowSeconds) {
  const nowMs = Date.now();
  const entry = memoryMfaFails.get(key);
  if (!entry || entry.expiresAt <= nowMs) {
    memoryMfaFails.set(key, { count: 1, expiresAt: nowMs + windowSeconds * 1000 });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

function memoryGet(key) {
  const entry = memoryMfaFails.get(key);
  if (!entry || entry.expiresAt <= Date.now()) return 0;
  return entry.count;
}

/** @returns {Promise<number>} pencere içindeki hata sayısı (bu hata dahil) */
async function registerMfaFailure(userId) {
  const key = mfaFailKey(userId);
  const { windowSeconds } = getMfaFailConfig();
  try {
    const redis = getRedis();
    if (typeof redis.incr !== 'function') throw new Error('incr yok');
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, windowSeconds);
    return Math.max(Number(count) || 0, memoryIncr(key, windowSeconds));
  } catch {
    return memoryIncr(key, windowSeconds);
  }
}

async function isMfaLocked(userId) {
  const key = mfaFailKey(userId);
  const { maxFails } = getMfaFailConfig();
  let count = memoryGet(key);
  try {
    const redis = getRedis();
    if (typeof redis.get === 'function') count = Math.max(count, Number(await redis.get(key)) || 0);
  } catch {
    // yedek sayaçla devam
  }
  return count >= maxFails;
}

async function clearMfaFailures(userId) {
  const key = mfaFailKey(userId);
  memoryMfaFails.delete(key);
  await safe(() => cacheDel(key), undefined);
}

/** Yalnızca testler: süreç içi yedek sayacı sıfırlar. */
function __resetMemoryMfaFails() {
  memoryMfaFails.clear();
}

const LOCKED_BODY = Object.freeze({
  error: 'Bu hesap için çok fazla başarısız giriş denemesi yapıldı. Lütfen bir süre sonra tekrar deneyin ya da şifrenizi sıfırlayın.',
  code: 'ACCOUNT_LOCKED',
});

module.exports = {
  getLoginFailConfig, failKey, isLoginLocked, registerLoginFailure, clearLoginFailures, LOCKED_BODY,
  lockAccount, getMfaFailConfig, registerMfaFailure, isMfaLocked, clearMfaFailures, __resetMemoryMfaFails,
};
