'use strict';

/**
 * Web paneli çerez oturumu middleware'leri (issue #524 / #525).
 *
 * CSRF iki katmanlıdır (ADR-001 #5):
 *  1. Oturuma bağlı token: `X-CSRF-Token` başlığı oturumun token'ıyla sabit zamanlı eşleşmeli.
 *  2. Origin: `Origin` başlığı `PUBLIC_WEB_ORIGIN`'e birebir eşit olmalı (yoksa da red).
 * Yalnızca ÇEREZLE kimliği doğrulanan ve durum değiştiren (POST/PUT/PATCH/DELETE) isteklere
 * uygulanır. Bearer istekleri (mobil) bu dosyaya hiç girmez — `middleware/auth.js` Bearer'ı
 * önce dener ve bulursa çerez dalına inmez.
 */

const { getPublicWebOrigin } = require('../config/webOrigin');
const { readCookie, serializeSessionCookie } = require('../utils/cookies');
const {
  WEB_SESSION_COOKIE, resolveWebSession, revokeAllWebSessions, csrfTokenMatches,
} = require('../services/webSessionService');
const { logSecurityEvent, EVENTS } = require('./securityLogger');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const ERRORS = Object.freeze({
  SESSION_INVALID: { error: 'Oturumunuzun süresi doldu, lütfen tekrar giriş yapın.', code: 'WEB_SESSION_INVALID' },
  ORIGIN_INVALID: { error: 'Güvenlik doğrulaması başarısız. Sayfayı yenileyip tekrar deneyin.', code: 'ORIGIN_INVALID' },
  CSRF_INVALID: { error: 'Güvenlik doğrulaması başarısız. Sayfayı yenileyip tekrar deneyin.', code: 'CSRF_INVALID' },
  SUSPENDED: { error: 'Hesabınız askıya alınmıştır.' },
  // #559: şifre adımını geçmiş ama 2FA'yı tamamlamamış ADMIN oturumu.
  MFA_REQUIRED: {
    error: 'Bu işlem için iki adımlı doğrulamayı tamamlamanız gerekiyor.',
    code: 'MFA_REQUIRED',
  },
  EMAIL_NOT_VERIFIED: {
    error: 'Paneli kullanabilmek için e-posta adresinizi doğrulamanız gerekiyor. Gelen kutunuzdaki bağlantıya tıklayın ya da yeni bir doğrulama e-postası isteyin.',
    code: 'EMAIL_NOT_VERIFIED',
  },
});

// E-postası doğrulanmamış RESTAURANT'ın çerezle erişebildiği uçlar (kullanıcı kararı,
// #534 düzeltme turu): oturumu okuma, çıkış ve doğrulamanın kendisi. Geri kalan her şey
// 403 EMAIL_NOT_VERIFIED. Bearer (mobil) yolu bu kapıya HİÇ girmez.
const EMAIL_UNVERIFIED_ALLOWED = Object.freeze([
  'GET /api/auth/web/session',
  'POST /api/auth/web/logout',
  'POST /api/auth/web/logout-all',
  'POST /api/auth/verify-email',
  'POST /api/auth/resend-verification',
]);

// #559: 2FA'sı doğrulanmamış (mfaVerifiedAt boş) ADMIN çerez oturumunun erişebildiği TEK uçlar:
// oturumu okuma, YALNIZCA bu oturumdan çıkış ve 2FA doğrulama/kurulum adımları. Geri kalan
// HER uç (admin dışı olanlar dahil: hesap silme, profil, mesaj...) 403 MFA_REQUIRED. Aksi halde
// şifreyi ele geçiren biri 2FA olmadan hesabı silebilir/değiştirebilirdi.
// `logout-all` BİLEREK yok: kullanıcının 2FA'lı diğer oturumlarını da kapatır.
// Not: `POST /api/auth/web/logout` bu middleware'den geçmez (controller oturumu kendisi çözer).
const ADMIN_MFA_PENDING_ALLOWED = Object.freeze([
  'GET /api/auth/web/session',
  'POST /api/auth/web/logout',
  'POST /api/admin/login/web/mfa',
  'POST /api/admin/login/web/mfa/enroll/start',
  'POST /api/admin/login/web/mfa/enroll/confirm',
  'POST /api/admin/login/web/mfa/enroll/activate',
]);

function requestSignature(req) {
  const pathOnly = String(req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, '');
  return `${String(req.method).toUpperCase()} ${pathOnly}`;
}

// Oturumu "dokunmadan" doğrulayan uçlar: panelin görünür sekmede periyodik yokladığı
// uçlar kullanıcı etkinliği değildir; boşta kalma süresini (72 sa) uzatırlarsa açık
// bırakılmış bir sekme oturumu hiç düşürmez.
const NO_TOUCH_REQUESTS = Object.freeze([
  'GET /api/notifications/unread-count',
  // #547: web admin menü rozetleri (bekleyen başvuru/şikâyet/yer talebi) — 30 dk'lık admin
  // boşta kalma süresini yoklama uzatmamalı.
  'GET /api/admin/badge-counts',
]);

/** Saf karar: bu istek oturumun boşta kalma süresini uzatmalı mı? */
function shouldTouchSession(req) {
  const sig = requestSignature(req).replace(/^HEAD /, 'GET ');
  return !NO_TOUCH_REQUESTS.includes(sig);
}

/** Saf karar: bu çerezli istek e-posta doğrulaması istemeli mi? */
function requiresVerifiedEmail(user, req) {
  if (!user || user.role !== 'RESTAURANT' || user.emailVerified === true) return false;
  const sig = requestSignature(req);
  // HEAD, GET ile aynı ucu okur.
  const asGet = sig.replace(/^HEAD /, 'GET ');
  return !EMAIL_UNVERIFIED_ALLOWED.includes(sig) && !EMAIL_UNVERIFIED_ALLOWED.includes(asGet);
}

/** Saf karar: bu çerezli istek 2FA tamamlanmadığı için reddedilmeli mi? (#559) */
function requiresAdminMfa(user, session, req) {
  if (!user || user.role !== 'ADMIN' || (session && session.mfaVerifiedAt)) return false;
  const sig = requestSignature(req).replace(/^HEAD /, 'GET ');
  return !ADMIN_MFA_PENDING_ALLOWED.includes(sig);
}

function getSessionCookie(req) {
  return readCookie(req.headers.cookie, WEB_SESSION_COOKIE);
}

function hasSessionCookie(req) {
  return getSessionCookie(req) !== null;
}

function isSafeMethod(method) {
  return SAFE_METHODS.has(String(method).toUpperCase());
}

/** Saf karar: istek Origin'i panel origin'iyle eşleşiyor mu? Env yoksa fail-closed. */
function originMatches(req) {
  const expected = getPublicWebOrigin();
  const origin = req.headers.origin;
  return !!expected && typeof origin === 'string' && origin === expected;
}

function reject(req, res, reason, body) {
  logSecurityEvent(EVENTS.WEB_CSRF_REJECTED, {
    ip: req.ip, path: req.path, method: req.method, requestId: req.id, reason,
  });
  return res.status(403).json(body);
}

/**
 * Oturum ÖNCESİ uçlar (web/login, web/google): CSRF token'ı yoktur ama Origin kontrolü
 * vardır — aksi halde başka bir site kullanıcının tarayıcısına bizim adımıza giriş
 * yaptırıp (login CSRF) kendi hesabına bağlayabilir.
 */
function requireWebOrigin(req, res, next) {
  if (!originMatches(req)) return reject(req, res, 'origin_mismatch', ERRORS.ORIGIN_INVALID);
  next();
}

/**
 * Çerezle doğrulanmış oturum için yazma korumaları. Geçerse null, geçmezse yanıtı yazıp
 * döner (çağıran `return` eder).
 */
function enforceWriteGuards(req, res, session) {
  if (isSafeMethod(req.method)) return null;
  if (!originMatches(req)) return reject(req, res, 'origin_mismatch', ERRORS.ORIGIN_INVALID);
  if (!csrfTokenMatches(session, req.headers['x-csrf-token'])) {
    return reject(req, res, 'csrf_mismatch', ERRORS.CSRF_INVALID);
  }
  return null;
}

/**
 * Çerezden kimlik doğrulama çekirdeği — `authenticate` (Bearer yoksa) ve
 * `requireWebSession` paylaşır. Başarıda `req.user` Bearer yolundakiyle AYNI şekildedir
 * (tam Prisma user kaydı); ek olarak `req.webSession` ve `req.authMethod = 'cookie'`.
 */
async function authenticateWithCookie(req, res, next) {
  const rawId = getSessionCookie(req);
  let resolved;
  try {
    resolved = await resolveWebSession(rawId, { touch: shouldTouchSession(req) });
  } catch (err) {
    return next(err);
  }

  if (!resolved) {
    logSecurityEvent(EVENTS.AUTH_FAILED, {
      ip: req.ip, path: req.path, requestId: req.id, reason: 'invalid_web_session',
    });
    // Geçersiz çerez HttpOnly olduğu için istemci silemez → sunucu temizler.
    res.set('Set-Cookie', serializeSessionCookie(WEB_SESSION_COOKIE, '', { maxAgeSeconds: 0 }));
    return res.status(401).json(ERRORS.SESSION_INVALID);
  }

  const { user, session } = resolved;
  if (user.isSuspended) {
    logSecurityEvent(EVENTS.SUSPENDED_ACCESS, {
      userId: user.id, ip: req.ip, path: req.path, requestId: req.id,
    });
    await revokeAllWebSessions(user.id, 'suspended_access');
    return res.status(403).json(ERRORS.SUSPENDED);
  }

  if (enforceWriteGuards(req, res, session)) return undefined;

  if (requiresAdminMfa(user, session, req)) {
    logSecurityEvent(EVENTS.ADMIN_MFA_GATE_REJECTED, {
      userId: user.id, ip: req.ip, path: req.path, method: req.method, requestId: req.id,
    });
    return res.status(403).json(ERRORS.MFA_REQUIRED);
  }

  if (requiresVerifiedEmail(user, req)) {
    return res.status(403).json(ERRORS.EMAIL_NOT_VERIFIED);
  }

  req.user = user;
  req.webSession = session;
  req.authMethod = 'cookie';
  next();
}

/** Yalnızca çerez oturumu kabul eden uçlar (web/session, web/logout-all). */
function requireWebSession(req, res, next) {
  if (!hasSessionCookie(req)) return res.status(401).json(ERRORS.SESSION_INVALID);
  return authenticateWithCookie(req, res, next);
}

module.exports = {
  ERRORS,
  getSessionCookie,
  hasSessionCookie,
  isSafeMethod,
  originMatches,
  requireWebOrigin,
  enforceWriteGuards,
  authenticateWithCookie,
  requireWebSession,
  requiresVerifiedEmail,
  requiresAdminMfa,
  ADMIN_MFA_PENDING_ALLOWED,
  shouldTouchSession,
  EMAIL_UNVERIFIED_ALLOWED,
  NO_TOUCH_REQUESTS,
};
