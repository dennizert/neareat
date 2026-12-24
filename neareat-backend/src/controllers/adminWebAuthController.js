'use strict';

/**
 * Admin web girişi + 2FA uçları (issue #548). S22-1: yalnızca HTTP çevirisi; iş kuralı
 * `services/adminWebAuthService.js` ve `services/adminMfaService.js`'te.
 *
 * Yetki route seviyesinde (`routes/admin.js`): oturum öncesi uç `requireWebOrigin`; oturumlu
 * uçlar `requireWebSession` (çerez + CSRF + Origin) + `requireAdmin` (+ oturum içi işlemlerde
 * `requireAdminMfa`).
 *
 * Kimlik yenilenen yanıtlarda yeni çerez yazılır; CSRF token'ı da yenilendiği için istemci
 * ardından `GET /api/auth/web/session` ile yeni `csrfToken`'ı okur.
 */

const { sendHttpError } = require('../utils/httpError');
const { serializeSessionCookie } = require('../utils/cookies');
const { logRequest } = require('../services/logService');
const { isEmailSendThrottledStrict } = require('../services/emailThrottle');
const { WEB_SESSION_COOKIE } = require('../services/webSessionService');
const { getSessionCookie } = require('../middleware/webSession');
const svc = require('../services/adminWebAuthService');
const mfa = require('../services/adminMfaService');

function setSessionCookie(res, rawId, maxAgeSeconds) {
  res.set('Set-Cookie', serializeSessionCookie(WEB_SESSION_COOKIE, rawId, { maxAgeSeconds }));
}

function clearSessionCookie(res) {
  res.set('Set-Cookie', serializeSessionCookie(WEB_SESSION_COOKIE, '', { maxAgeSeconds: 0 }));
}

function ctx(req) {
  return { previousRawId: getSessionCookie(req), ip: req.ip, path: req.path, requestId: req.id };
}

function auth(req) {
  return { user: req.user, session: req.webSession, rawId: getSessionCookie(req) };
}

function fail(res, err, next) {
  if (err && err.clearSessionCookie) clearSessionCookie(res);
  return sendHttpError(res, err, next);
}

function noStore(res) {
  res.set('Cache-Control', 'no-store');
}

// POST /api/admin/login/web { email, password } → 204 + Set-Cookie (mfaVerifiedAt = null)
async function adminWebLogin(req, res, next) {
  try {
    const { user, rawId, maxAgeSeconds } = await svc.loginAdminWeb(req.body, ctx(req));
    setSessionCookie(res, rawId, maxAgeSeconds);
    noStore(res);
    logRequest({ req: { ...req, user }, page: 'Admin Web Giriş', action: 'Admin web paneline şifreyle giriş yaptı' }).catch(() => {});
    res.status(204).end();
  } catch (err) { fail(res, err, next); }
}

// POST /api/admin/login/web/mfa { code } | { recoveryCode }
//   TOTP → 204; kurtarma kodu → 200 { recoveryCodesRemaining }. İkisinde de kimlik yenilenir.
async function adminWebMfa(req, res, next) {
  try {
    const out = await svc.verifyMfaStep(auth(req), req.body, ctx(req));
    setSessionCookie(res, out.rawId, out.maxAgeSeconds);
    noStore(res);
    logRequest({ req, page: 'Admin Web Giriş', action: 'İki adımlı doğrulamayı tamamladı' }).catch(() => {});
    if (out.recoveryCodesRemaining !== undefined) {
      return res.status(200).json({ recoveryCodesRemaining: out.recoveryCodesRemaining });
    }
    return res.status(204).end();
  } catch (err) { return fail(res, err, next); }
}

// POST /api/admin/login/web/mfa/enroll/start — ilk kayıtta gövdesiz; oturum içi yeniden
// kurulumda (2FA etkin + oturum doğrulanmış) `{ password }`. → 200 { expiresInSeconds }
async function enrollStart(req, res, next) {
  try {
    const purpose = await svc.resolveEnrollPurpose(auth(req));
    const opts = { ...ctx(req), isThrottled: isEmailSendThrottledStrict };
    const out = purpose === mfa.PURPOSES.REENROLL
      ? await svc.startReenrollment(auth(req), req.body, opts)
      : await svc.sendEnrollmentCode(auth(req), purpose, opts);
    noStore(res);
    res.status(200).json({ expiresInSeconds: out.expiresInSeconds });
  } catch (err) { fail(res, err, next); }
}

// POST /api/admin/login/web/mfa/enroll/confirm { emailCode } → 200 { otpauthUri, manualEntryKey } (bir kez)
async function enrollConfirm(req, res, next) {
  try {
    const purpose = await svc.resolveEnrollPurpose(auth(req));
    const out = await svc.confirmEnrollment(auth(req), req.body, purpose);
    noStore(res);
    res.status(200).json(out);
  } catch (err) { fail(res, err, next); }
}

// POST /api/admin/login/web/mfa/enroll/activate { code }
//   ilk kayıt → 200 { recoveryCodes: string[10] } (bir kez)
//   yeniden kurulum → 200 { recoveryCodes: [], otherSessionsRevoked } (kodlar değişmez)
// İkisinde de kimlik yenilenir (yeni çerez).
async function enrollActivate(req, res, next) {
  try {
    const purpose = await svc.resolveEnrollPurpose(auth(req));
    const out = await svc.activateEnrollment(auth(req), req.body, purpose, ctx(req));
    setSessionCookie(res, out.rawId, out.maxAgeSeconds);
    noStore(res);
    const reenroll = purpose === mfa.PURPOSES.REENROLL;
    logRequest({
      req, page: 'Admin Hesap Güvenliği',
      action: reenroll ? 'İki adımlı doğrulamayı yeniden kurdu' : 'İki adımlı doğrulamayı etkinleştirdi',
    }).catch(() => {});
    if (reenroll) return res.status(200).json({ recoveryCodes: [], otherSessionsRevoked: out.otherSessionsRevoked });
    return res.status(200).json({ recoveryCodes: out.recoveryCodes });
  } catch (err) { return fail(res, err, next); }
}

// POST /api/admin/login/web/mfa/recovery-codes { code } → 200 { recoveryCodes }
async function regenerateRecoveryCodes(req, res, next) {
  try {
    const out = await svc.regenerateRecoveryCodes(auth(req), req.body, ctx(req));
    noStore(res);
    logRequest({ req, page: 'Admin Hesap Güvenliği', action: 'Kurtarma kodlarını yeniledi' }).catch(() => {});
    res.status(200).json(out);
  } catch (err) { fail(res, err, next); }
}

// GET /api/admin/mfa → { enabled, enabledAt, recoveryCodesRemaining }
async function getMfaSummary(req, res, next) {
  try {
    noStore(res);
    res.json(await mfa.getMfaSummary(req.user.id));
  } catch (err) { fail(res, err, next); }
}

module.exports = {
  adminWebLogin,
  adminWebMfa,
  enrollStart,
  enrollConfirm,
  enrollActivate,
  regenerateRecoveryCodes,
  getMfaSummary,
};
