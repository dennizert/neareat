'use strict';

const { cacheGet, cacheSet } = require('./redis');

// E-posta-başına gönderim throttle'ı (S14-B1): mail-bomb + Resend kota tüketimini sınırlar.
// IP-bazlı authLimiter'ın üstüne, ADRES bazlı bir tavan koyar (IP rotasyonuna karşı).
const EMAIL_SEND_MAX = parseInt(process.env.EMAIL_SEND_MAX_PER_HOUR || '3', 10);
const EMAIL_SEND_WINDOW_SEC = 60 * 60;

// Bu e-posta+aksiyon için saatlik gönderim limitine ulaşıldıysa true döner (ve mail
// gönderilmemeli). Ulaşılmadıysa sayacı artırıp false döner. Redis erişilemezse fail-open
// (false) — kullanılabilirlik korunur, IP limiti yine devrede.
async function isEmailSendThrottled(action, email) {
  const key = `email-throttle:${action}:${String(email).toLowerCase()}`;
  const count = Number(await cacheGet(key).catch(() => 0)) || 0;
  if (count >= EMAIL_SEND_MAX) return true;
  await cacheSet(key, count + 1, EMAIL_SEND_WINDOW_SEC).catch(() => {});
  return false;
}

module.exports = { isEmailSendThrottled };
