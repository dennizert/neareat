'use strict';

const { getRedis, cacheGet, cacheSet } = require('./redis');

// E-posta-başına gönderim throttle'ı (S14-B1): mail-bomb + Resend kota tüketimini sınırlar.
// IP-bazlı authLimiter'ın üstüne, ADRES bazlı bir tavan koyar (IP rotasyonuna karşı).
const EMAIL_SEND_MAX = parseInt(process.env.EMAIL_SEND_MAX_PER_HOUR || '3', 10);
const EMAIL_SEND_WINDOW_SEC = 60 * 60;

function throttleKey(action, email) {
  return `email-throttle:${action}:${String(email).toLowerCase()}`;
}

// Bu e-posta+aksiyon için saatlik gönderim limitine ulaşıldıysa true döner (ve mail
// gönderilmemeli). Ulaşılmadıysa sayacı artırıp false döner. Redis erişilemezse fail-open
// (false) — kullanılabilirlik korunur, IP limiti yine devrede.
async function isEmailSendThrottled(action, email) {
  const key = throttleKey(action, email);
  const count = Number(await cacheGet(key).catch(() => 0)) || 0;
  if (count >= EMAIL_SEND_MAX) return true;
  await cacheSet(key, count + 1, EMAIL_SEND_WINDOW_SEC).catch(() => {});
  return false;
}

// ─── Sıkı sürüm (admin 2FA e-posta kodu) ────────────────────────────────────────
// Admin 2FA kurulum kodu gönderimi IP sınırı dışında (#561) olduğundan bu sayaç kodun tahmin
// edilme hızının da tavanıdır (gönderim başına en fazla 5 deneme). Bu yüzden:
//  - Sayım atomik: `SET key 0 EX ttl NX` + `INCR` tek MULTI'de (paralel istekler tavanı aşamaz,
//    anahtar her zaman süreli).
//  - Redis hata verirse süreç içi yedek sayaç kullanılır (fail-CLOSED eğilimli, replika başına;
//    loginAttempts.claimMfaAttempt ile aynı yaklaşım). Redis sağlıklıyken yedek kullanılmaz.
// Anahtar ve tavan `isEmailSendThrottled` ile aynıdır.

const memorySends = new Map(); // key → { count, expiresAt }

function memoryClaim(key) {
  const now = Date.now();
  const entry = memorySends.get(key);
  if (!entry || entry.expiresAt <= now) {
    memorySends.set(key, { count: 1, expiresAt: now + EMAIL_SEND_WINDOW_SEC * 1000 });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

async function isEmailSendThrottledStrict(action, email) {
  const key = throttleKey(action, email);
  let count;
  try {
    const redis = getRedis();
    if (!redis || typeof redis.multi !== 'function') throw new Error('Redis MULTI yok');
    const results = await redis.multi().set(key, 0, 'EX', EMAIL_SEND_WINDOW_SEC, 'NX').incr(key).exec();
    const incr = Array.isArray(results) ? results[1] : null;
    if (!incr || incr[0]) throw new Error('INCR sonucu yok');
    count = Number(incr[1]);
    if (!Number.isFinite(count)) throw new Error('Geçersiz sayaç yanıtı');
  } catch {
    count = memoryClaim(key);
  }
  return count > EMAIL_SEND_MAX;
}

/** Yalnızca testler: süreç içi yedek sayacı sıfırlar. */
function __resetMemoryEmailSends() {
  memorySends.clear();
}

module.exports = { isEmailSendThrottled, isEmailSendThrottledStrict, __resetMemoryEmailSends };
