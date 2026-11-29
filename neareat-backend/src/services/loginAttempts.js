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

const { cacheGet, cacheSet, cacheDel } = require('./redis');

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

const LOCKED_BODY = Object.freeze({
  error: 'Bu hesap için çok fazla başarısız giriş denemesi yapıldı. Lütfen bir süre sonra tekrar deneyin ya da şifrenizi sıfırlayın.',
  code: 'ACCOUNT_LOCKED',
});

module.exports = {
  getLoginFailConfig, failKey, isLoginLocked, registerLoginFailure, clearLoginFailures, LOCKED_BODY,
};
