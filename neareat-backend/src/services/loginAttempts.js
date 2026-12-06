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

// ─── 2FA deneme hakkı (#548, düzeltme turu O1) ──────────────────────────────────
// Hesap başına, şifre sayacından AYRI: başarılı şifre girişi şifre sayacını sıfırlar; 2FA
// sayacı aynı anahtarda kalsaydı saldırgan (şifreyi bilen) her 4 hatada yeniden giriş yapıp
// 2FA'yı sınırsız deneyebilirdi. Bu sayacı yalnızca başarılı 2FA sıfırlar.
//
// Hak, kod KARŞILAŞTIRILMADAN ÖNCE atomik olarak harcanır (`claimMfaAttempt`): paralel 20+
// istek de eşikten fazla kod karşılaştıramaz. Başarıda sayaç silinir (`clearMfaFailures`);
// sistem kaynaklı hatada (eşzamanlı yazma, sır çözülemedi) hak geri verilir (`refundMfaAttempt`).
//
// Redis: `SET key 0 EX ttl NX` + `INCR key` tek MULTI içinde → sayaç ve süre atomik birlikte
// (Redis 2.6.12+; `EXPIRE NX` Redis 7 isterdi). Süreç içi yedek sayaç YALNIZCA Redis hata
// verdiğinde kullanılır (fail-CLOSED eğilimli; aiRateLimit S14-B5 ile aynı yaklaşım) — Redis
// sağlıklıyken kullanılırsa replikalar arası eski sayılar kilidi erkene çekerdi.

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

function memoryEntry(key) {
  const entry = memoryMfaFails.get(key);
  if (!entry || entry.expiresAt <= Date.now()) {
    memoryMfaFails.delete(key);
    return null;
  }
  return entry;
}

function memoryIncr(key, windowSeconds, delta = 1) {
  const entry = memoryEntry(key);
  if (!entry) {
    const count = Math.max(0, delta);
    memoryMfaFails.set(key, { count, expiresAt: Date.now() + windowSeconds * 1000 });
    return count;
  }
  entry.count = Math.max(0, entry.count + delta);
  return entry.count;
}

function redisClient() {
  const redis = getRedis();
  if (!redis || typeof redis.multi !== 'function') throw new Error('Redis MULTI yok');
  return redis;
}

/**
 * Bir 2FA deneme hakkı harcar (karşılaştırmadan ÖNCE çağrılır).
 * @returns {Promise<{ count: number, allowed: boolean }>} `allowed=false` → eşik aşıldı, kod
 *   karşılaştırılmamalı.
 */
async function claimMfaAttempt(userId) {
  const key = mfaFailKey(userId);
  const { maxFails, windowSeconds } = getMfaFailConfig();
  let count;
  try {
    const results = await redisClient().multi().set(key, 0, 'EX', windowSeconds, 'NX').incr(key).exec();
    const incrResult = Array.isArray(results) ? results[1] : null;
    if (!incrResult || incrResult[0]) throw new Error('INCR sonucu yok');
    count = Number(incrResult[1]);
  } catch {
    count = memoryIncr(key, windowSeconds);
  }
  return { count, allowed: count <= maxFails };
}

/** Sistem kaynaklı başarısızlıkta harcanan hakkı geri verir (kullanıcının suçu değil). */
async function refundMfaAttempt(userId) {
  const key = mfaFailKey(userId);
  try {
    await redisClient().decr(key);
  } catch {
    memoryIncr(key, getMfaFailConfig().windowSeconds, -1);
  }
}

async function isMfaLocked(userId) {
  const key = mfaFailKey(userId);
  const { maxFails } = getMfaFailConfig();
  let count;
  try {
    count = Number(await redisClient().get(key)) || 0;
  } catch {
    count = memoryEntry(key)?.count || 0;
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
  lockAccount, getMfaFailConfig, claimMfaAttempt, refundMfaAttempt, isMfaLocked, clearMfaFailures, mfaFailKey, __resetMemoryMfaFails,
};
