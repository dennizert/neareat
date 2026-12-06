'use strict';

/**
 * Admin web girişi ve 2FA akışları (issue #548; ADR-001 #4, #9, §3). S22-1: `req`/`res` almaz.
 *
 * Akış: şifre (`loginAdminWeb`) → oturum `mfaVerifiedAt=null` → TOTP / kurtarma kodu
 * (`verifyMfaStep`) ya da ilk kez: e-posta kodu → otpauth URI → ilk TOTP (`*Enrollment`).
 * 2FA doğrulandığında ve etkinleştirildiğinde oturum kimliği YENİLENİR (session fixation).
 *
 * Deneme sınırları (FAZ2-ANALIZ §4-8):
 *  - Oturum başına 5 hatalı 2FA → oturum silinir. Hak, karşılaştırmadan ÖNCE atomik olarak
 *    harcanır (paralel istekler sınırı aşamaz).
 *  - Hesap başına 15 dk'da 10 hatalı 2FA → mevcut hesap kilidi (`LOGIN_ACCOUNT_LOCKED`, 429).
 *    Bu sayaç başarılı ŞİFRE girişiyle sıfırlanmaz → oturumu yenileyerek sınırsız deneme yok.
 *
 * Güvenlik olaylarına sır, TOTP kodu, kurtarma kodu, e-posta kodu ya da şifre YAZILMAZ.
 */

const bcrypt = require('bcryptjs');
const prisma = require('../utils/prisma');
const { HttpError } = require('../utils/httpError');
const { DUMMY_HASH } = require('../utils/dummyHash');
const logger = require('../utils/logger');
const { logSecurityEvent, EVENTS } = require('../middleware/securityLogger');
const { sendAdminMfaCodeEmail } = require('./emailService');
const {
  createWebSession, rotateWebSession, revokeWebSession, revokeOtherWebSessions, sessionKey,
} = require('./webSessionService');
const {
  isLoginLocked, registerLoginFailure, clearLoginFailures, lockAccount, LOCKED_BODY,
  claimMfaAttempt, refundMfaAttempt, isMfaLocked, clearMfaFailures, getMfaFailConfig,
} = require('./loginAttempts');
const mfa = require('./adminMfaService');

const SESSION_MFA_MAX_FAILS = 5;

// Restoran web girişiyle (webAuthService.INVALID_CREDENTIALS) birebir aynı gövde: RESTAURANT,
// USER ve yanlış şifre aynı yanıtı alır → hesabın varlığı ve rolü sızmaz.
const INVALID_CREDENTIALS = Object.freeze({ error: 'E-posta veya şifre hatalı' });
const SUSPENDED = Object.freeze({ error: 'Hesabınız askıya alınmıştır.' });

const ERRORS = Object.freeze({
  CODE_INVALID: (attemptsRemaining) => ({
    error: 'Doğrulama kodu hatalı. Telefonunuzun saatinin otomatik ayarlı olduğundan emin olun.',
    code: 'MFA_CODE_INVALID',
    attemptsRemaining,
  }),
  RECOVERY_INVALID: (attemptsRemaining) => ({
    error: 'Kurtarma kodu hatalı ya da daha önce kullanılmış.',
    code: 'MFA_CODE_INVALID',
    attemptsRemaining,
  }),
  SESSION_TERMINATED: {
    error: 'Çok fazla hatalı deneme yapıldı. Güvenliğiniz için oturum kapatıldı, lütfen yeniden giriş yapın.',
    code: 'WEB_SESSION_INVALID',
  },
  EMAIL_THROTTLED: {
    error: 'Çok fazla kod istendi. Lütfen bir süre sonra tekrar deneyin.',
    code: 'EMAIL_THROTTLED',
  },
  EMAIL_SEND_FAILED: {
    error: 'Doğrulama kodu gönderilemedi. Lütfen birkaç dakika sonra tekrar deneyin.',
    code: 'EMAIL_SEND_FAILED',
  },
  PASSWORD_INVALID: { error: 'Şifre hatalı.', code: 'PASSWORD_INVALID' },
  // Düzeltme turu (inceleme 4): şifre hiç gönderilmediyse hata sayacı ARTMAZ.
  PASSWORD_REQUIRED: {
    error: 'İki adımlı doğrulamayı yeniden kurmak için şifrenizi girin.',
    code: 'PASSWORD_REQUIRED',
  },
  // Sistem kaynaklı (eşzamanlı yazma) — kullanıcının deneme hakkından düşmez.
  CONFLICT: {
    error: 'Aynı anda başka bir işlem yapıldı. Lütfen yeni bir kodla tekrar deneyin.',
    code: 'MFA_CONFLICT',
  },
  SESSION_GONE: {
    error: 'Oturumunuzun süresi doldu, lütfen tekrar giriş yapın.',
    code: 'WEB_SESSION_INVALID',
  },
});

function ctxFields(ctx = {}) {
  return { ip: ctx.ip, requestId: ctx.requestId };
}

// ─── Şifre adımı ─────────────────────────────────────────────────────────────

/**
 * @param {{ email: string, password: string }} credentials (email trim+lowercase gelmiş)
 * @param {{ previousRawId?: string|null, ip?: string, path?: string, requestId?: string }} ctx
 * @returns {Promise<{ user: object, rawId: string, csrfToken: string, maxAgeSeconds: number }>}
 */
async function loginAdminWeb({ email, password }, ctx = {}) {
  // Mobil/web restoran girişiyle ORTAK hesap kilidi (services/loginAttempts.js).
  if (await isLoginLocked(email)) {
    logSecurityEvent(EVENTS.LOGIN_ACCOUNT_LOCKED, { ...ctxFields(ctx), path: ctx.path });
    throw new HttpError(429, LOCKED_BODY);
  }

  const user = await prisma.user.findUnique({ where: { email } });
  const valid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);

  if (!user || !user.passwordHash || !valid) {
    await registerLoginFailure(email);
    logSecurityEvent(EVENTS.AUTH_FAILED, { ...ctxFields(ctx), path: ctx.path, reason: 'admin_web_login_failed' });
    throw new HttpError(401, INVALID_CREDENTIALS);
  }
  await clearLoginFailures(email);
  if (user.role !== 'ADMIN') {
    logSecurityEvent(EVENTS.AUTH_FAILED, { ...ctxFields(ctx), path: ctx.path, reason: 'admin_web_login_failed' });
    throw new HttpError(401, INVALID_CREDENTIALS);
  }
  if (user.isSuspended) {
    logSecurityEvent(EVENTS.SUSPENDED_ACCESS, { userId: user.id, ...ctxFields(ctx), path: ctx.path });
    throw new HttpError(403, SUSPENDED);
  }

  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  const session = await createWebSession(user.id, { previousRawId: ctx.previousRawId, role: 'ADMIN' });
  logSecurityEvent(EVENTS.ADMIN_WEB_LOGIN, { userId: user.id, ...ctxFields(ctx) });
  return { user, ...session };
}

// ─── 2FA deneme hakları ──────────────────────────────────────────────────────

/** Hesap kilitliyse 429 (şifre adımıyla aynı gövde). */
async function assertNotLocked(user, ctx) {
  if (await isLoginLocked(user.email) || await isMfaLocked(user.id)) {
    logSecurityEvent(EVENTS.LOGIN_ACCOUNT_LOCKED, { userId: user.id, ...ctxFields(ctx), stage: 'mfa' });
    throw new HttpError(429, LOCKED_BODY);
  }
}

/**
 * Oturumun 2FA deneme hakkından birini KARŞILAŞTIRMADAN ÖNCE atomik olarak harcar.
 * Hak kalmadıysa oturum silinir ve 401 fırlatılır. Satır hiç yoksa (ör. aynı oturumla gelen
 * ikinci istek, ilki kimliği zaten yeniledi) çerez TEMİZLENMEDEN 401 — yeni çerezi silmesin
 * ve yanlış "hak tükendi" olayı yazılmasın (inceleme 5).
 * @returns {Promise<number>} harcanan hak dahil denenen sayı
 */
async function claimSessionAttempt(rawId, user, ctx) {
  const id = sessionKey(rawId);
  const { count } = await prisma.webSession.updateMany({
    where: { id, mfaFailedAttempts: { lt: SESSION_MFA_MAX_FAILS } },
    data: { mfaFailedAttempts: { increment: 1 } },
  });
  const row = await prisma.webSession.findUnique({ where: { id }, select: { mfaFailedAttempts: true } });
  if (!row) throw new HttpError(401, ERRORS.SESSION_GONE);
  if (!count) await terminateSession(rawId, user, ctx);
  return row.mfaFailedAttempts;
}

/** Sistem kaynaklı başarısızlıkta oturumun harcanan hakkını geri verir. */
async function refundSessionAttempt(rawId) {
  await prisma.webSession.updateMany({
    where: { id: sessionKey(rawId), mfaFailedAttempts: { gt: 0 } },
    data: { mfaFailedAttempts: { decrement: 1 } },
  }).catch(() => {});
}

/** Başarılı doğrulamadan sonra (kimlik yenilenmeyen akışlarda) sayacı sıfırlar. */
async function releaseSessionAttempts(rawId) {
  await prisma.webSession.updateMany({ where: { id: sessionKey(rawId) }, data: { mfaFailedAttempts: 0 } })
    .catch(() => {});
}

async function terminateSession(rawId, user, ctx) {
  await revokeWebSession(rawId).catch(() => {});
  logSecurityEvent(EVENTS.ADMIN_MFA_FAILED, {
    userId: user.id, ...ctxFields(ctx), reason: 'session_attempts_exhausted', sessionTerminated: true,
  });
  const err = new HttpError(401, ERRORS.SESSION_TERMINATED);
  err.clearSessionCookie = true;
  throw err;
}

async function lockAndThrow(rawId, user, ctx) {
  await lockAccount(user.email);
  logSecurityEvent(EVENTS.LOGIN_ACCOUNT_LOCKED, { userId: user.id, ...ctxFields(ctx), stage: 'mfa' });
  await revokeWebSession(rawId).catch(() => {});
  const err = new HttpError(429, LOCKED_BODY);
  err.clearSessionCookie = true;
  throw err;
}

/**
 * Hatalı 2FA girişinin sonuçları: olay, gerekirse hesap kilidi / oturum silme. Her zaman fırlatır.
 * Hak (oturum + hesap) karşılaştırmadan önce zaten harcanmıştır.
 */
async function failMfa({ rawId, user, ctx, usedAttempts, accountFails, method, reason }) {
  logSecurityEvent(EVENTS.ADMIN_MFA_FAILED, {
    userId: user.id, ...ctxFields(ctx), method, reason, sessionFailures: usedAttempts, accountFailures: accountFails,
  });
  if (accountFails >= getMfaFailConfig().maxFails) await lockAndThrow(rawId, user, ctx);
  if (usedAttempts >= SESSION_MFA_MAX_FAILS) await terminateSession(rawId, user, ctx);

  const remaining = Math.max(0, SESSION_MFA_MAX_FAILS - usedAttempts);
  throw new HttpError(400, method === 'recovery' ? ERRORS.RECOVERY_INVALID(remaining) : ERRORS.CODE_INVALID(remaining));
}

/**
 * Bir 2FA karşılaştırmasını deneme haklarıyla sarar (düzeltme turu O1):
 *  1. hesap kilitliyse 429
 *  2. oturum hakkı ve HESAP hakkı karşılaştırmadan ÖNCE atomik harcanır — paralel istekler
 *     eşikten fazla kod karşılaştıramaz; hesap eşiği aşılmışsa kod hiç karşılaştırılmaz
 *  3. sistem kaynaklı sonuç (eşzamanlı yazma `conflict`, 503, beklenmeyen hata, iş kuralı
 *     hatası) kullanıcının hakkından DÜŞMEZ — iki hak da geri verilir
 *  4. başarıda hesap sayacı silinir
 * @param {() => Promise<{ ok: boolean, reason?: string }>} compare
 */
async function withMfaAttempt({ user, rawId, ctx, method }, compare) {
  await assertNotLocked(user, ctx);
  const usedAttempts = await claimSessionAttempt(rawId, user, ctx);
  const account = await claimMfaAttempt(user.id);
  if (!account.allowed) await lockAndThrow(rawId, user, ctx);

  const refund = async () => {
    await refundSessionAttempt(rawId);
    await refundMfaAttempt(user.id);
  };

  let result;
  try {
    result = await compare();
  } catch (err) {
    await refund();
    throw reportUnreadable(err, user, ctx);
  }
  if (!result.ok && result.reason === 'conflict') {
    await refund();
    throw new HttpError(409, ERRORS.CONFLICT);
  }
  if (!result.ok) {
    return failMfa({ rawId, user, ctx, usedAttempts, accountFails: account.count, method, reason: result.reason });
  }
  await clearMfaFailures(user.id);
  return result;
}

/** Şifresi çözülemeyen sır: 500 değil, olay + ayırt edilebilir 503 (FAZ2-ANALIZ §8). */
function reportUnreadable(err, user, ctx) {
  if (err instanceof HttpError && err.body?.code === mfa.ERRORS.SECRET_UNREADABLE.code) {
    logSecurityEvent(EVENTS.ADMIN_MFA_SECRET_UNREADABLE, { userId: user.id, ...ctxFields(ctx) });
  }
  return err;
}

// ─── 2FA adımı (giriş) ───────────────────────────────────────────────────────

/**
 * @param {{ user: object, session: object, rawId: string }} auth çözülmüş admin oturumu
 * @param {{ code?: string, recoveryCode?: string }} input
 * @returns {Promise<{ rawId: string, csrfToken: string, maxAgeSeconds: number,
 *   recoveryCodesRemaining?: number }>}
 */
async function verifyMfaStep({ user, session, rawId }, { code, recoveryCode }, ctx = {}) {
  const record = await mfa.getMfaRecord(user.id);
  if (!mfa.isEnabled(record)) throw new HttpError(409, mfa.ERRORS.NOT_ENABLED);
  const method = recoveryCode !== undefined ? 'recovery' : 'totp';
  const result = await withMfaAttempt({ user, rawId, ctx, method }, () => (method === 'recovery'
    ? mfa.consumeRecoveryCode(user.id, recoveryCode)
    : mfa.verifyUserTotp(user.id, code)));

  const rotated = await rotateWebSession(rawId, session, { mfaVerifiedAt: new Date(Date.now()) });
  logSecurityEvent(EVENTS.ADMIN_MFA_VERIFIED, { userId: user.id, ...ctxFields(ctx), method });
  if (method === 'recovery') {
    logSecurityEvent(EVENTS.ADMIN_MFA_RECOVERY_USED, { userId: user.id, ...ctxFields(ctx), remaining: result.remaining });
    return { ...rotated, recoveryCodesRemaining: result.remaining };
  }
  return rotated;
}

// ─── Kayıt / yeniden kurulum ─────────────────────────────────────────────────

/**
 * E-posta kodunu üretir ve YALNIZCA hesabın kayıtlı e-postasına gönderir.
 * Adres başı saatlik sınır (`EMAIL_SEND_MAX_PER_HOUR`); Resend hatasında 503, oturum açık kalır.
 * @param {(action: string, email: string) => Promise<boolean>} isThrottled
 */
async function sendEnrollmentCode({ user }, purpose, { isThrottled, ...ctx } = {}) {
  // Önce yapılandırma/durum (kod üretmeden): anahtar yoksa ya da 2FA zaten etkinse e-posta gitmez.
  mfa.assertConfigured();
  if (purpose === mfa.PURPOSES.ENROLL && mfa.isEnabled(await mfa.getMfaRecord(user.id))) {
    throw new HttpError(409, mfa.ERRORS.ALREADY_ENABLED);
  }
  if (isThrottled && await isThrottled('adminmfa', user.email)) throw new HttpError(429, ERRORS.EMAIL_THROTTLED);

  const { code, expiresAt } = await mfa.issueEmailCode(user.id, purpose);
  try {
    await sendAdminMfaCodeEmail(user.email, user.displayName, code);
  } catch (err) {
    await mfa.discardEmailCode(user.id);
    logger.error('[EMAIL] Admin 2FA kodu gönderilemedi', { userId: user.id, error: err.message });
    throw new HttpError(503, ERRORS.EMAIL_SEND_FAILED);
  }
  logSecurityEvent(EVENTS.ADMIN_MFA_EMAIL_CODE_SENT, { userId: user.id, ...ctxFields(ctx), purpose });
  return { expiresAt, expiresInSeconds: Math.round(mfa.EMAIL_CODE_TTL_MS / 1000) };
}

/** @returns {Promise<{ otpauthUri: string, manualEntryKey: string }>} */
async function confirmEnrollment({ user }, { emailCode }, purpose) {
  return mfa.confirmEmailCode(user, emailCode, purpose);
}

/**
 * İlk TOTP ile etkinleştirir, oturum kimliğini yeniler (mfaVerifiedAt = şimdi).
 * REENROLL'da kullanıcının DİĞER bütün web oturumları iptal edilir.
 * @returns {Promise<{ rawId, csrfToken, maxAgeSeconds, recoveryCodes: string[]|null,
 *   otherSessionsRevoked?: boolean }>}
 */
async function activateEnrollment({ user, session, rawId }, { code }, purpose, ctx = {}) {
  // İş hatası (ör. 409/400 "kurulum başlatılmadı") ve sistem hatası deneme hakkı yemez.
  const result = await withMfaAttempt({ user, rawId, ctx, method: 'totp' },
    () => mfa.activatePendingSecret(user.id, code, purpose));

  const rotated = await rotateWebSession(rawId, session, { mfaVerifiedAt: new Date(Date.now()) });
  logSecurityEvent(EVENTS.ADMIN_MFA_ENROLLED, { userId: user.id, ...ctxFields(ctx), purpose });

  if (purpose === mfa.PURPOSES.REENROLL) {
    const revoked = await revokeOtherWebSessions(user.id, rotated.rawId, 'mfa_reenrolled');
    return { ...rotated, recoveryCodes: null, otherSessionsRevoked: revoked !== null };
  }
  return { ...rotated, recoveryCodes: result.recoveryCodes };
}

/**
 * `enroll/*` uçlarının hangi akışta olduğuna karar verir (#548):
 *  - 2FA etkin değil → ENROLL (ilk kayıt)
 *  - 2FA etkin VE bu oturumda doğrulanmış → REENROLL (oturum içi yeniden kurulum)
 *  - 2FA etkin ama oturum doğrulanmamış → 409 (mevcut sır değişmez)
 */
async function resolveEnrollPurpose({ user, session }) {
  const record = await mfa.getMfaRecord(user.id);
  if (!mfa.isEnabled(record)) return mfa.PURPOSES.ENROLL;
  if (session && session.mfaVerifiedAt) return mfa.PURPOSES.REENROLL;
  throw new HttpError(409, mfa.ERRORS.ALREADY_ENABLED);
}

/**
 * Oturum içi yeniden kurulumun ilk adımı: şifre yeniden doğrulanır, sonra e-posta kodu gider.
 * Şifre hatası hesap kilidi sayacına yazılır (şifre girişiyle ortak).
 */
async function startReenrollment({ user }, { password } = {}, ctx = {}) {
  // Şifre hiç gönderilmediyse bu bir şifre DENEMESİ değildir (ör. ilk kurulum sihirbazının
  // ikinci sekmede yeniden gönderdiği gövdesiz istek): sayaç artmaz, ayrı kod döner.
  if (typeof password !== 'string' || password.length === 0) {
    throw new HttpError(400, ERRORS.PASSWORD_REQUIRED);
  }
  if (await isLoginLocked(user.email)) {
    logSecurityEvent(EVENTS.LOGIN_ACCOUNT_LOCKED, { userId: user.id, ...ctxFields(ctx), stage: 'reenroll' });
    throw new HttpError(429, LOCKED_BODY);
  }
  const valid = await bcrypt.compare(password, user.passwordHash ?? DUMMY_HASH);
  if (!user.passwordHash || !valid) {
    await registerLoginFailure(user.email);
    logSecurityEvent(EVENTS.AUTH_FAILED, { userId: user.id, ...ctxFields(ctx), reason: 'admin_reenroll_password_failed' });
    throw new HttpError(400, ERRORS.PASSWORD_INVALID);
  }
  return sendEnrollmentCode({ user }, mfa.PURPOSES.REENROLL, ctx);
}

/**
 * Kurtarma kodlarını yeniler — geçerli TOTP ister. Eski kodların hiçbiri çalışmaz.
 * @returns {Promise<{ recoveryCodes: string[] }>}
 */
async function regenerateRecoveryCodes({ user, rawId }, { code }, ctx = {}) {
  await withMfaAttempt({ user, rawId, ctx, method: 'totp' }, () => mfa.verifyUserTotp(user.id, code));
  await releaseSessionAttempts(rawId);
  const recoveryCodes = await mfa.regenerateRecoveryCodes(user.id);
  logSecurityEvent(EVENTS.ADMIN_MFA_RECOVERY_REGENERATED, { userId: user.id, ...ctxFields(ctx) });
  return { recoveryCodes };
}

module.exports = {
  SESSION_MFA_MAX_FAILS,
  INVALID_CREDENTIALS,
  ERRORS,
  loginAdminWeb,
  verifyMfaStep,
  resolveEnrollPurpose,
  sendEnrollmentCode,
  confirmEnrollment,
  activateEnrollment,
  startReenrollment,
  regenerateRecoveryCodes,
};
