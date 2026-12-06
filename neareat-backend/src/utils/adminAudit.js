'use strict';

/**
 * Admin işlemleri denetim kaydı (issue #549; FAZ2-ANALIZ §5). Tek tip olay: `ADMIN_ACTION`
 * (`logSecurityEvent` → stdout JSON + Sentry). Kalıcı iz ayrıca `UserLog`'dadır (`logRequest`,
 * admin Loglar ekranı).
 *
 * Gövde DAR tutulur — yalnızca kim/ne/hangi hedef/nasıl/sonuç. Şifre, token, levha içeriği,
 * red nedeni metni, yorum metni YAZILMAZ (testle sabitlendi): bu alanlar ne olay ne Sentry için
 * gereklidir ve kayıt kalıcıdır.
 *
 * Best-effort: kayıt yazılamazsa (Sentry/serileştirme hatası) işlem DÜŞMEZ.
 * Kayıt uca bağlıdır, istemciye değil: mobil (Bearer) ile yapılan işlem de olay üretir.
 */

const { logSecurityEvent, EVENTS } = require('../middleware/securityLogger');
const logger = require('./logger');

const ADMIN_ACTIONS = Object.freeze({
  RESTAURANT_APPROVE: 'RESTAURANT_APPROVE',
  RESTAURANT_REJECT: 'RESTAURANT_REJECT',
  TAX_CERTIFICATE_VIEW: 'TAX_CERTIFICATE_VIEW', // #550 ile ortak sabit
  USER_SUSPEND: 'USER_SUSPEND',
  USER_UNSUSPEND: 'USER_UNSUSPEND',
  REVIEW_DELETE: 'REVIEW_DELETE',
  REPORT_HANDLE: 'REPORT_HANDLE',
  JOB_RUN: 'JOB_RUN',
  PLACE_REQUEST_REVIEW: 'PLACE_REQUEST_REVIEW',
});

/** @returns {'cookie'|'bearer'} */
function authMethodOf(req) {
  return req && req.authMethod === 'cookie' ? 'cookie' : 'bearer';
}

/**
 * @param {import('express').Request} req
 * @param {{ action: string, targetType: string, targetId?: string|null, result: 'ok'|'error',
 *   detail?: Record<string, string|number|boolean|null> }} entry `detail` yalnızca kısa, metin
 *   olmayan alanlar içindir (ör. `job`, `reportAction`, `status`).
 */
function auditAdminAction(req, { action, targetType, targetId = null, result, detail }) {
  try {
    logSecurityEvent(EVENTS.ADMIN_ACTION, {
      adminId: req.user?.id ?? null,
      action,
      targetType,
      targetId: targetId ?? null,
      authMethod: authMethodOf(req),
      requestId: req.id,
      ip: req.ip,
      result,
      ...(detail ? { detail } : {}),
    });
  } catch (err) {
    try { logger.warn('[audit] ADMIN_ACTION yazılamadı', { action, error: err.message }); } catch { /* yut */ }
  }
}

/**
 * Bir admin işlemini denetimli çalıştırır: başarıda `ok`, hata fırlatırsa `error` yazar ve hatayı
 * aynen geri fırlatır (yanıt davranışı değişmez).
 * @template T
 * @param {import('express').Request} req
 * @param {{ action: string, targetType: string, targetId?: string|null, detail?: object }} meta
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withAdminAudit(req, meta, fn) {
  try {
    const out = await fn();
    auditAdminAction(req, { ...meta, result: 'ok' });
    return out;
  } catch (err) {
    auditAdminAction(req, { ...meta, result: 'error' });
    throw err;
  }
}

module.exports = { ADMIN_ACTIONS, auditAdminAction, withAdminAudit, authMethodOf };
