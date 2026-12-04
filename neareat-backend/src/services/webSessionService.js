'use strict';

/**
 * Web paneli çerez oturumu (ADR-001 #4, §5; issue #524 / #525).
 *
 * Model: tarayıcıdaki `__Host-eatlas_sid` çerezi 32 baytlık OPAK rastgele bir kimlik
 * taşır; DB'de (`web_sessions`) yalnızca o kimliğin HMAC'i durur. Mobilin 7 günlük JWT'sinin
 * aksine bu oturum sunucu tarafında İPTAL EDİLEBİLİR (çıkış, şifre sıfırlama, askıya alma).
 *
 * Süreler: restoran 72 saat boşta / 14 gün mutlak; admin (#547) 30 dk / 8 saat. Boşta kalma sayacı
 * (`idleExpiresAt`) ve `lastSeenAt` her istekte DEĞİL, en çok 5 dakikada bir yazılır —
 * her panel isteğine bir UPDATE eklemek DB'ye gereksiz yazma yükü bindirirdi. Bedeli:
 * boşta kalma süresi ±5 dk hassasiyetle işler.
 *
 * S22-1: servis `req`/`res` almaz; HTTP çevirisi `middleware/webSession.js` ve
 * `controllers/webAuthController.js`'te.
 *
 * Zaman `Date.now()` üzerinden okunur → testler saati `jest.spyOn(Date, 'now')` ile ilerletir.
 */

const crypto = require('crypto');
const prisma = require('../utils/prisma');
const { hashToken } = require('../utils/tokenHash');
const logger = require('../utils/logger');
const { logSecurityEvent, EVENTS } = require('../middleware/securityLogger');

const WEB_SESSION_COOKIE = '__Host-eatlas_sid';

// Web oturumu açabilen roller. Faz 1: RESTAURANT; Faz 2 (#547): ADMIN (2FA kapısıyla —
// middleware/adminGate.js). USER asla. Hangi GİRİŞ ucunun hangi rolü kabul ettiği ayrıca
// denetlenir (restoran girişi admin'i, admin girişi restoranı reddeder).
const WEB_SESSION_ROLES = Object.freeze(['RESTAURANT', 'ADMIN']);
// Faz 1 satırlarında `role` kolonu yoktu; o satırlar yalnızca RESTAURANT olabilirdi.
const DEFAULT_SESSION_ROLE = 'RESTAURANT';

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_RAW_ID_LENGTH = 128; // base64url(32 bayt) = 43 karakter; çöp girdiyi DB'ye taşıma

function readPositiveNumber(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Rol bazlı süreler. Restoran (Faz 1): 72 sa boşta / 14 gün mutlak. Admin (#547, ADR #4):
 * 30 dk boşta / 8 sa mutlak — `WEB_SESSION_ADMIN_IDLE_MINUTES`, `WEB_SESSION_ADMIN_ABSOLUTE_HOURS`.
 * @param {string} [role]
 * @returns {{ idleMs: number, absoluteMs: number }}
 */
function getSessionDurations(role = DEFAULT_SESSION_ROLE) {
  if (role === 'ADMIN') {
    return {
      idleMs: readPositiveNumber('WEB_SESSION_ADMIN_IDLE_MINUTES', 30) * 60 * 1000,
      absoluteMs: readPositiveNumber('WEB_SESSION_ADMIN_ABSOLUTE_HOURS', 8) * HOUR_MS,
    };
  }
  return {
    idleMs: readPositiveNumber('WEB_SESSION_IDLE_HOURS', 72) * HOUR_MS,
    absoluteMs: readPositiveNumber('WEB_SESSION_ABSOLUTE_DAYS', 14) * 24 * HOUR_MS,
  };
}

/**
 * `lastSeenAt` yazma aralığı: en çok 5 dk, ama boşta kalma süresinin 1/30'undan uzun değil.
 * Restoranda (72 sa) 5 dk kalır; admin'de (30 dk) 1 dk olur → boşta kalma süresi, yazma
 * aralığı yüzünden en çok 1 dk erken dolar (5 dk'lık aralık 30 dk'lık sürenin 1/6'sını yerdi).
 */
function touchIntervalFor(role) {
  return Math.min(TOUCH_INTERVAL_MS, Math.floor(getSessionDurations(role).idleMs / 30));
}

/** Satırın rolü — Faz 1 satırlarında null → RESTAURANT. */
function sessionRole(session) {
  return (session && session.role) || DEFAULT_SESSION_ROLE;
}

function now() {
  return new Date(Date.now());
}

/** Ham oturum kimliği → DB anahtarı. Alan ayrımı için önek: e-posta token hash'leriyle çakışmaz. */
function sessionKey(rawId) {
  return hashToken(`websid:${rawId}`);
}

function randomToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function isUsableRawId(rawId) {
  return typeof rawId === 'string' && rawId.length > 0 && rawId.length <= MAX_RAW_ID_LENGTH;
}

/**
 * Saf karar: oturum satırı `at` anında geçerli mi?
 * @returns {boolean}
 */
function isSessionLive(session, at) {
  if (!session || session.revokedAt) return false;
  const t = at.getTime();
  return t < new Date(session.idleExpiresAt).getTime()
    && t < new Date(session.absoluteExpiresAt).getTime();
}

/**
 * Yeni oturum açar. `previousRawId` verilirse (istekte gelen eski çerez) o satır silinir:
 * giriş HER ZAMAN yeni kimlik üretir, eski bir değer asla yeniden kullanılmaz (session
 * fixation koruması).
 *
 * @param {string} userId
 * @param {{ previousRawId?: string|null, role?: string, mfaVerifiedAt?: Date|null,
 *   absoluteExpiresAt?: Date|null }} [opts] `role` oturuma sabitlenir (varsayılan RESTAURANT);
 *   `absoluteExpiresAt` verilirse (kimlik yenileme) mutlak bitiş UZAMAZ.
 * @returns {Promise<{ rawId: string, csrfToken: string, maxAgeSeconds: number }>}
 */
async function createWebSession(userId, {
  previousRawId = null, role = DEFAULT_SESSION_ROLE, mfaVerifiedAt = null, absoluteExpiresAt = null,
} = {}) {
  if (isUsableRawId(previousRawId)) {
    await prisma.webSession.deleteMany({ where: { id: sessionKey(previousRawId) } });
  }

  const { idleMs, absoluteMs } = getSessionDurations(role);
  const at = now();
  const rawId = randomToken();
  const csrfToken = randomToken();
  const absoluteAt = absoluteExpiresAt
    ? new Date(absoluteExpiresAt)
    : new Date(at.getTime() + absoluteMs);

  await prisma.webSession.create({
    data: {
      id: sessionKey(rawId),
      userId,
      role,
      csrfSecret: csrfToken,
      idleExpiresAt: new Date(Math.min(at.getTime() + idleMs, absoluteAt.getTime())),
      absoluteExpiresAt: absoluteAt,
      lastSeenAt: at,
      ...(mfaVerifiedAt ? { mfaVerifiedAt } : {}),
    },
  });

  const maxAgeSeconds = Math.max(0, Math.floor((absoluteAt.getTime() - at.getTime()) / 1000));
  return { rawId, csrfToken, maxAgeSeconds };
}

/**
 * Oturum kimliğini YENİLER (#548: 2FA doğrulaması ve etkinleştirmesi — session fixation).
 * Eski satır silinir, yeni satır aynı kullanıcı/rol ve AYNI mutlak bitişle açılır; CSRF
 * token'ı da yenilenir (istemci `GET /api/auth/web/session` ile yenisini okur).
 *
 * @param {string} previousRawId
 * @param {object} session çözülmüş mevcut oturum satırı
 * @param {{ mfaVerifiedAt?: Date|null }} [opts]
 */
async function rotateWebSession(previousRawId, session, { mfaVerifiedAt = session.mfaVerifiedAt || null } = {}) {
  return createWebSession(session.userId, {
    previousRawId,
    role: sessionRole(session),
    mfaVerifiedAt,
    absoluteExpiresAt: session.absoluteExpiresAt,
  });
}

/**
 * Çerezdeki ham kimliği geçerli bir oturuma çözer.
 * Süresi dolmuş/iptal edilmiş satır görülürse silinir (tembel temizlik).
 *
 * @param {string|null} rawId
 * @param {{ touch?: boolean }} [opts] `touch=false` → oturum doğrulanır ama `lastSeenAt` /
 *   boşta kalma süresi İLERİ İTİLMEZ (arka plan yoklamaları kullanıcı etkinliği sayılmaz).
 * @returns {Promise<{ session: object, user: object } | null>}
 */
async function resolveWebSession(rawId, { touch = true } = {}) {
  if (!isUsableRawId(rawId)) return null;

  const id = sessionKey(rawId);
  const row = await prisma.webSession.findUnique({ where: { id }, include: { user: true } });
  if (!row) return null;

  const at = now();
  // Rol iki kez denetlenir: web oturumu açabilen bir rol mü VE oturum açılırkenki rolle aynı mı
  // (#547: rolü sonradan değişen hesabın — ör. RESTAURANT→ADMIN — oturumu geçersizdir; aksi
  // halde 72 saatlik restoran oturumu admin oturumuna dönüşürdü).
  if (!isSessionLive(row, at) || !row.user || !WEB_SESSION_ROLES.includes(row.user.role)
    || row.user.role !== sessionRole(row)) {
    await prisma.webSession.deleteMany({ where: { id } }).catch(() => {});
    return null;
  }

  const { user, ...session } = row;
  const role = sessionRole(session);

  if (touch && at.getTime() - new Date(session.lastSeenAt).getTime() >= touchIntervalFor(role)) {
    const { idleMs } = getSessionDurations(role);
    const idleExpiresAt = new Date(Math.min(
      at.getTime() + idleMs,
      new Date(session.absoluteExpiresAt).getTime(),
    ));
    // Dokunma başarısız olsa bile istek geçerlidir — oturum zaten canlı.
    await prisma.webSession.update({ where: { id }, data: { lastSeenAt: at, idleExpiresAt } })
      .then(() => { session.lastSeenAt = at; session.idleExpiresAt = idleExpiresAt; })
      .catch(() => {});
  }

  return { session, user };
}

/** Tek oturumu siler (çıkış). */
async function revokeWebSession(rawId) {
  if (!isUsableRawId(rawId)) return 0;
  const { count } = await prisma.webSession.deleteMany({ where: { id: sessionKey(rawId) } });
  return count;
}

/**
 * Kullanıcının BÜTÜN web oturumlarını siler (çıkış-hepsi, şifre sıfırlama, askıya alma,
 * hesap silme). Mobil JWT'ler etkilenmez (ADR §8).
 *
 * Hata FIRLATMAZ: çağıran akış (ör. şifre sıfırlama) asıl işini tamamlamıştır ve bu adımın
 * düşmesi o işi geri almamalı. Hata loglanır, güvenlik olayı (Sentry) üretilir ve `null`
 * döner — çağıran dönüş değerine bakmadan "oturumlar kapatıldı" DEMEMELİ.
 *
 * @param {string} userId
 * @param {string} reason log için
 * @returns {Promise<number|null>} silinen satır sayısı, hata durumunda null
 */
async function revokeAllWebSessions(userId, reason) {
  try {
    const { count } = await prisma.webSession.deleteMany({ where: { userId } });
    return count;
  } catch (err) {
    logger.error('[webSession] Oturumlar iptal edilemedi', { userId, reason, error: err.message });
    logSecurityEvent(EVENTS.WEB_SESSION_REVOKE_FAILED, { userId, reason }); // → Sentry
    return null;
  }
}

/**
 * Kullanıcının, verilen (mevcut) oturum DIŞINDAKİ bütün web oturumlarını siler (#548: 2FA
 * yeniden kurulumu). Hata fırlatmaz; `revokeAllWebSessions` ile aynı sözleşme.
 * @returns {Promise<number|null>}
 */
async function revokeOtherWebSessions(userId, keepRawId, reason) {
  try {
    const keepId = isUsableRawId(keepRawId) ? sessionKey(keepRawId) : null;
    const where = keepId ? { userId, NOT: { id: keepId } } : { userId };
    const { count } = await prisma.webSession.deleteMany({ where });
    return count;
  } catch (err) {
    logger.error('[webSession] Diğer oturumlar iptal edilemedi', { userId, reason, error: err.message });
    logSecurityEvent(EVENTS.WEB_SESSION_REVOKE_FAILED, { userId, reason });
    return null;
  }
}

/**
 * Oturumdaki hatalı 2FA sayacını atomik olarak artırır (#548).
 * @returns {Promise<number>} yeni sayı
 */
async function incrementMfaFailures(rawId) {
  const row = await prisma.webSession.update({
    where: { id: sessionKey(rawId) },
    data: { mfaFailedAttempts: { increment: 1 } },
    select: { mfaFailedAttempts: true },
  });
  return row.mfaFailedAttempts;
}

/**
 * CSRF token karşılaştırması — sabit zamanlı. İki tarafın SHA-256 özeti karşılaştırılır:
 * `timingSafeEqual` eşit uzunluk ister ve uzunluk farkı da sızmamalı.
 */
function csrfTokenMatches(session, provided) {
  if (!session || typeof session.csrfSecret !== 'string' || typeof provided !== 'string' || !provided) {
    return false;
  }
  const a = crypto.createHash('sha256').update(session.csrfSecret).digest();
  const b = crypto.createHash('sha256').update(provided).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  WEB_SESSION_COOKIE,
  WEB_SESSION_ROLES,
  DEFAULT_SESSION_ROLE,
  TOUCH_INTERVAL_MS,
  getSessionDurations,
  touchIntervalFor,
  sessionRole,
  sessionKey,
  isSessionLive,
  createWebSession,
  rotateWebSession,
  resolveWebSession,
  revokeWebSession,
  revokeAllWebSessions,
  revokeOtherWebSessions,
  incrementMfaFailures,
  csrfTokenMatches,
};
