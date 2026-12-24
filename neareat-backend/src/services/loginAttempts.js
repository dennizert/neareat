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
// Redis: harcama, iade ve okuma birer Lua betiğiyle atomik yapılır. Sayaç her zaman süreli
// tutulur; iade olmayan/süresi dolmuş anahtarı yeniden yaratmaz ve sayacı 0'ın altına
// indirmez. Süresiz ya da negatif kalmış eski bir anahtar (önceki sürüm) ilk dokunuşta
// pencereye bağlanır/sıfırlanır → kilit en geç bir pencere sonra kendiliğinden kalkar.
// Süreç içi yedek sayaç YALNIZCA Redis hata verdiğinde kullanılır (fail-CLOSED eğilimli;
// aiRateLimit S14-B5 ile aynı yaklaşım) — Redis sağlıklıyken kullanılırsa replikalar arası
// eski sayılar kilidi erkene çekerdi.

// KEYS[1] = sayaç, ARGV[1] = pencere (sn). Negatif/sayısal olmayan değer sıfırlanır, süresiz
// anahtara süre verilir; sonra INCR (INCR mevcut süreyi korur).
const MFA_CLAIM_SCRIPT = `
local n = tonumber(redis.call('GET', KEYS[1]) or '')
if n == nil or n < 0 then
  redis.call('SET', KEYS[1], 0, 'EX', ARGV[1])
elseif redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return redis.call('INCR', KEYS[1])`;

// Anahtar yoksa hiçbir şey yapmaz; 1 ya da altındaysa siler (0 = anahtar yok); aksi halde
// DECR (süre korunur), süresizse süre verir.
const MFA_REFUND_SCRIPT = `
local n = tonumber(redis.call('GET', KEYS[1]) or '')
if n == nil then return 0 end
if n <= 1 then
  redis.call('DEL', KEYS[1])
  return 0
end
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return redis.call('DECR', KEYS[1])`;

// Sayacı okur; negatif/bozuk değeri siler, süresiz anahtara süre verir.
const MFA_PEEK_SCRIPT = `
local v = redis.call('GET', KEYS[1])
if not v then return 0 end
local n = tonumber(v)
if n == nil or n < 0 then
  redis.call('DEL', KEYS[1])
  return 0
end
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return n`;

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

function memoryIncr(key, windowSeconds) {
  const entry = memoryEntry(key);
  if (!entry) {
    memoryMfaFails.set(key, { count: 1, expiresAt: Date.now() + windowSeconds * 1000 });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

/** Bellek yedeğinde iade: kayıt yoksa yaratmaz, 0'a inince siler (süresi değişmez). */
function memoryRefund(key) {
  const entry = memoryEntry(key);
  if (!entry) return;
  entry.count -= 1;
  if (entry.count <= 0) memoryMfaFails.delete(key);
}

/** Betiği Redis'te çalıştırır; Redis yoksa/hata verirse fırlatır (çağıran bellek yedeğine düşer). */
async function runMfaScript(script, key, windowSeconds) {
  const redis = getRedis();
  if (!redis || typeof redis.eval !== 'function') throw new Error('Redis EVAL yok');
  const result = Number(await redis.eval(script, 1, key, windowSeconds));
  if (!Number.isFinite(result)) throw new Error('Geçersiz sayaç yanıtı');
  return result;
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
    count = await runMfaScript(MFA_CLAIM_SCRIPT, key, windowSeconds);
  } catch {
    count = memoryIncr(key, windowSeconds);
  }
  return { count, allowed: count <= maxFails };
}

/** Sistem kaynaklı başarısızlıkta harcanan hakkı geri verir (kullanıcının suçu değil). */
async function refundMfaAttempt(userId) {
  const key = mfaFailKey(userId);
  const { windowSeconds } = getMfaFailConfig();
  try {
    await runMfaScript(MFA_REFUND_SCRIPT, key, windowSeconds);
  } catch {
    memoryRefund(key);
  }
}

async function isMfaLocked(userId) {
  const key = mfaFailKey(userId);
  const { maxFails, windowSeconds } = getMfaFailConfig();
  let count;
  try {
    count = await runMfaScript(MFA_PEEK_SCRIPT, key, windowSeconds);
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
