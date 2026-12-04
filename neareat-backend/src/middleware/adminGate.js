'use strict';

/**
 * Admin uçlarının ek kapıları (Faz 2, issue #547; ADR-001 #21). `requireAdmin` gibi ROUTE
 * seviyesinde uygulanır (S22-1) — servise girmez.
 *
 *  - `requireAdminMfa`: ÇEREZLE gelen admin isteği, oturumunda 2FA doğrulanmadıysa
 *    (`webSession.mfaVerifiedAt` boş) 403 `MFA_REQUIRED`. Bearer (mobil) istekleri bu fazda
 *    muaftır: mobil admin Faz 4'e kadar 2FA'sız çalışır (bilinen, kabul edilmiş açık).
 *  - `adminWebOnlyGuard`: `ADMIN_WEB_ONLY=true` iken Bearer ile gelen admin isteklerini (mobil
 *    `POST /api/admin/login` dahil) 403 `ADMIN_WEB_ONLY` ile reddeder. Varsayılan KAPALI; Faz 4'te
 *    açılır. Çerezli (2FA'lı) web admin etkilenmez.
 *
 * Bayrak her istekte env'den okunur → yeniden başlatmadan değişmez ama testler env'i değiştirebilir.
 */

const { logSecurityEvent, EVENTS } = require('./securityLogger');

const ERRORS = Object.freeze({
  MFA_REQUIRED: {
    error: 'Bu işlem için iki adımlı doğrulamayı tamamlamanız gerekiyor.',
    code: 'MFA_REQUIRED',
  },
  ADMIN_WEB_ONLY: {
    error: 'Yönetim işlemleri artık yalnızca web panelinden yapılabilir.',
    code: 'ADMIN_WEB_ONLY',
  },
});

function isAdminWebOnly(env = process.env) {
  return String(env.ADMIN_WEB_ONLY || '').trim().toLowerCase() === 'true';
}

function hasBearer(req) {
  const h = req.headers.authorization;
  return typeof h === 'string' && h.startsWith('Bearer ');
}

/**
 * @param {{ always?: boolean }} [opts] `always=true` → Bearer başlığı olmasa da reddet (mobil
 *   `POST /api/admin/login`: Bearer'ı VEREN uç; başlıksız gelir).
 */
function adminWebOnlyGuard({ always = false } = {}) {
  return function adminWebOnly(req, res, next) {
    if (!isAdminWebOnly() || (!always && !hasBearer(req))) return next();
    logSecurityEvent(EVENTS.ADMIN_BEARER_REJECTED, {
      ip: req.ip, path: req.originalUrl?.split('?')[0], method: req.method, requestId: req.id,
    });
    return res.status(403).json(ERRORS.ADMIN_WEB_ONLY);
  };
}

/** `authenticate` + `requireAdmin` SONRASINDA. */
function requireAdminMfa(req, res, next) {
  if (req.authMethod !== 'cookie') return next();
  if (req.webSession && req.webSession.mfaVerifiedAt) return next();
  logSecurityEvent(EVENTS.ADMIN_MFA_GATE_REJECTED, {
    userId: req.user?.id, ip: req.ip, path: req.originalUrl?.split('?')[0], requestId: req.id,
  });
  return res.status(403).json(ERRORS.MFA_REQUIRED);
}

module.exports = { ERRORS, isAdminWebOnly, adminWebOnlyGuard, requireAdminMfa };
