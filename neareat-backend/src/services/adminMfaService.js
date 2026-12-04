'use strict';

/**
 * Admin TOTP 2FA çekirdeği (issue #546; HTTP akışı #548). S22-1: `req`/`res` almaz; beklenen iş
 * hataları `HttpError` ile, gövde controller'da aynen yazılır.
 *
 * Kayıt yaşam döngüsü (`AdminMfa`, kullanıcı başına tek satır):
 *   start   → e-posta kodu üretilir (yalnızca HMAC'i saklanır), `enrollPurpose` sabitlenir
 *   confirm → kod doğruysa YENİ sır üretilir, şifreli `pendingSecretEnc`'e yazılır, otpauth URI
 *             bir kez döner (kod tüketildiği için ikinci çağrı URI vermez)
 *   activate→ ilk TOTP bekleyen sırla doğrulanınca sır etkinleşir (`secretEnc`, `enabledAt`)
 *             ve ENROLL'da 10 kurtarma kodu bir kez döner
 *
 * Güvenlik kuralları:
 *  - Sır düz metin olarak DB'ye hiç yazılmaz (utils/mfaCrypto, AES-256-GCM).
 *  - TOTP tekrar koruması: kabul edilen adım `lastUsedStep`'e KOŞULLU yazılır
 *    (`lastUsedStep < adım`) → aynı kod / eski kod, paralel isteklerde bile ikinci kez geçmez.
 *  - Kurtarma kodu tüketimi iyimser kilitle (`version`) yapılır: eşzamanlı iki tüketim
 *    birbirinin silmesini geri getiremez.
 *  - E-posta kodu deneme sayacı karşılaştırmadan ÖNCE atomik artırılır: paralel tahminler
 *    5 deneme sınırını aşamaz.
 *  - Bu modül loglamaz; güvenlik olaylarını çağıran (adminWebAuthService) yazar ve olay
 *    gövdesine sır/kod KOYMAZ.
 *
 * Zaman `Date.now()` üzerinden okunur → testler `jest.spyOn(Date, 'now')` ile ilerletir.
 */

const crypto = require('crypto');
const prisma = require('../utils/prisma');
const { HttpError } = require('../utils/httpError');
const { hashToken } = require('../utils/tokenHash');
const totp = require('../utils/totp');
const { encryptSecret, decryptSecret, isMfaConfigured, MfaNotConfiguredError } = require('../utils/mfaCrypto');
const { generateRecoveryCodes, hashRecoveryCode, RECOVERY_CODE_COUNT } = require('../utils/recoveryCodes');

const PURPOSES = Object.freeze({ ENROLL: 'ENROLL', REENROLL: 'REENROLL' });
const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
const EMAIL_CODE_MAX_ATTEMPTS = 5;
const ISSUER = 'Eatlas';

const ERRORS = Object.freeze({
  NOT_CONFIGURED: {
    error: 'İki adımlı doğrulama sunucuda yapılandırılmamış. Lütfen sistem yöneticisiyle iletişime geçin.',
    code: 'MFA_NOT_CONFIGURED',
  },
  ALREADY_ENABLED: {
    error: 'İki adımlı doğrulama bu hesapta zaten etkin.',
    code: 'MFA_ALREADY_ENABLED',
  },
  NOT_ENABLED: {
    error: 'Bu hesapta iki adımlı doğrulama henüz kurulmamış.',
    code: 'MFA_ENROLL_REQUIRED',
  },
  ENROLL_NOT_STARTED: {
    error: 'Kurulum adımı bulunamadı. Lütfen yeni bir doğrulama kodu isteyerek baştan başlayın.',
    code: 'MFA_ENROLL_NOT_STARTED',
  },
  EMAIL_CODE_INVALID: {
    error: 'Doğrulama kodu hatalı ya da süresi dolmuş. Lütfen kontrol edin veya yeni kod isteyin.',
    code: 'EMAIL_CODE_INVALID',
  },
  SECRET_UNREADABLE: {
    error: 'İki adımlı doğrulama şu anda doğrulanamıyor. Kurtarma kodunuzu kullanın ya da sistem yöneticisiyle iletişime geçin.',
    code: 'MFA_SECRET_UNREADABLE',
  },
});

function nowDate() {
  return new Date(Date.now());
}

/** MFA_ENCRYPTION_KEY yoksa ayırt edilebilir 503 (sessizce şifresiz saklama YOK). */
function assertConfigured() {
  if (!isMfaConfigured()) throw new HttpError(503, ERRORS.NOT_CONFIGURED);
}

function wrapCrypto(fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof MfaNotConfiguredError) throw new HttpError(503, ERRORS.NOT_CONFIGURED);
    throw err;
  }
}

/** Şifreli sırrı çözer; anahtar değişmişse ya da değer bozuksa ayırt edilebilir hata. */
function openSecret(encoded) {
  try {
    return decryptSecret(encoded);
  } catch (err) {
    if (err instanceof MfaNotConfiguredError) throw new HttpError(503, ERRORS.NOT_CONFIGURED);
    throw new HttpError(503, ERRORS.SECRET_UNREADABLE);
  }
}

function emailCodeHash(userId, code) {
  return hashToken(`mfaemail:${userId}:${code}`);
}

function generateEmailCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

/** @returns {Promise<object|null>} */
function getMfaRecord(userId) {
  return prisma.adminMfa.findUnique({ where: { userId } });
}

function isEnabled(record) {
  return !!(record && record.enabledAt && record.secretEnc);
}

/**
 * Oturumun 2FA durumu (`GET /api/auth/web/session` → `mfa`).
 *  - restoran oturumu → 'none'
 *  - admin, 2FA kaydı yok/etkin değil → 'enroll'
 *  - admin, etkin ama bu oturumda doğrulanmamış → 'required'
 *  - admin, doğrulanmış → 'none'
 */
async function mfaStatusForSession(user, session) {
  if (!user || user.role !== 'ADMIN') return 'none';
  const record = await getMfaRecord(user.id);
  if (!isEnabled(record)) return 'enroll';
  return session && session.mfaVerifiedAt ? 'none' : 'required';
}

function recoveryCodesRemaining(record) {
  return Array.isArray(record?.recoveryCodeHashes) ? record.recoveryCodeHashes.length : 0;
}

/** Hesap güvenliği ekranı için özet (sır/kod içermez). */
async function getMfaSummary(userId) {
  const record = await getMfaRecord(userId);
  return {
    enabled: isEnabled(record),
    enabledAt: record?.enabledAt || null,
    recoveryCodesRemaining: recoveryCodesRemaining(record),
  };
}

// ─── Kayıt: e-posta kodu ──────────────────────────────────────────────────────

/**
 * Kayıt (ENROLL) ya da yeniden kurulum (REENROLL) için e-posta kodu üretir ve saklar.
 * Gönderimi çağıran yapar (kod yalnızca dönüş değerinde, e-postaya gider).
 *
 * @returns {Promise<{ code: string, expiresAt: Date }>}
 */
async function issueEmailCode(userId, purpose) {
  assertConfigured();
  const record = await getMfaRecord(userId);
  if (purpose === PURPOSES.ENROLL && isEnabled(record)) throw new HttpError(409, ERRORS.ALREADY_ENABLED);
  if (purpose === PURPOSES.REENROLL && !isEnabled(record)) throw new HttpError(409, ERRORS.NOT_ENABLED);

  const code = generateEmailCode();
  const expiresAt = new Date(Date.now() + EMAIL_CODE_TTL_MS);
  // Yeni kod, önceki bekleyen sırrı da geçersiz kılar: akış her zaman baştan ilerler.
  const fields = {
    emailCodeHash: emailCodeHash(userId, code),
    emailCodeExpiresAt: expiresAt,
    emailCodeAttempts: 0,
    enrollPurpose: purpose,
    pendingSecretEnc: null,
  };
  await prisma.adminMfa.upsert({
    where: { userId },
    create: { userId, ...fields },
    update: { ...fields, version: { increment: 1 } },
  });
  return { code, expiresAt };
}

/** Gönderilemeyen kodu geçersiz kılar (Resend hatası → kullanıcı yeni kod ister). */
async function discardEmailCode(userId) {
  await prisma.adminMfa.updateMany({
    where: { userId },
    data: { emailCodeHash: null, emailCodeExpiresAt: null, emailCodeAttempts: 0 },
  }).catch(() => {});
}

/**
 * E-posta kodunu doğrular; doğruysa yeni sır üretip BEKLEYEN olarak saklar ve otpauth URI'sini
 * döner. Kod tüketilir → ikinci çağrı URI vermez (akış `start`'tan yeniden başlar).
 *
 * @returns {Promise<{ otpauthUri: string, manualEntryKey: string }>}
 */
async function confirmEmailCode(user, inputCode, purpose) {
  assertConfigured();
  const record = await getMfaRecord(user.id);
  if (purpose === PURPOSES.ENROLL && isEnabled(record)) throw new HttpError(409, ERRORS.ALREADY_ENABLED);
  if (purpose === PURPOSES.REENROLL && !isEnabled(record)) throw new HttpError(409, ERRORS.NOT_ENABLED);

  const code = typeof inputCode === 'string' || typeof inputCode === 'number'
    ? String(inputCode).replace(/\s+/g, '')
    : '';

  // Deneme hakkı karşılaştırmadan ÖNCE atomik olarak harcanır.
  const { count: claimed } = await prisma.adminMfa.updateMany({
    where: {
      userId: user.id,
      enrollPurpose: purpose,
      emailCodeHash: { not: null },
      emailCodeExpiresAt: { gt: nowDate() },
      emailCodeAttempts: { lt: EMAIL_CODE_MAX_ATTEMPTS },
    },
    data: { emailCodeAttempts: { increment: 1 } },
  });
  if (!claimed) throw new HttpError(400, ERRORS.EMAIL_CODE_INVALID);

  const expectedHash = /^\d{6}$/.test(code) ? emailCodeHash(user.id, code) : null;
  const current = await getMfaRecord(user.id);
  const matched = !!expectedHash && current?.emailCodeHash === expectedHash;

  if (!matched) {
    if ((current?.emailCodeAttempts || 0) >= EMAIL_CODE_MAX_ATTEMPTS) await discardEmailCode(user.id);
    throw new HttpError(400, ERRORS.EMAIL_CODE_INVALID);
  }

  const secret = totp.generateSecret();
  const pendingSecretEnc = wrapCrypto(() => encryptSecret(secret));
  // Kod yalnızca bir kez tüketilir: eşzamanlı ikinci doğru istek koşulu karşılamaz.
  const { count } = await prisma.adminMfa.updateMany({
    where: { userId: user.id, emailCodeHash: expectedHash },
    data: {
      emailCodeHash: null, emailCodeExpiresAt: null, emailCodeAttempts: 0,
      pendingSecretEnc, version: { increment: 1 },
    },
  });
  if (!count) throw new HttpError(400, ERRORS.EMAIL_CODE_INVALID);

  return {
    otpauthUri: totp.buildOtpauthUri(secret, user.email, ISSUER),
    manualEntryKey: totp.base32Encode(secret),
  };
}

/**
 * Bekleyen sırrı ilk TOTP ile etkinleştirir.
 * ENROLL: 10 kurtarma kodu üretilir ve DÜZ METİN yalnızca bu dönüşte verilir.
 * REENROLL: eski sır bu anda geçersizleşir; kurtarma kodları değişmez (ayrı yenileme ucu var).
 *
 * @returns {Promise<{ ok: true, recoveryCodes: string[]|null } | { ok: false, reason: string }>}
 */
async function activatePendingSecret(userId, inputCode, purpose, { nowMs = Date.now() } = {}) {
  assertConfigured();
  const record = await getMfaRecord(userId);
  if (purpose === PURPOSES.ENROLL && isEnabled(record)) throw new HttpError(409, ERRORS.ALREADY_ENABLED);
  if (purpose === PURPOSES.REENROLL && !isEnabled(record)) throw new HttpError(409, ERRORS.NOT_ENABLED);
  if (!record || !record.pendingSecretEnc || record.enrollPurpose !== purpose) {
    throw new HttpError(400, ERRORS.ENROLL_NOT_STARTED);
  }

  const secret = openSecret(record.pendingSecretEnc);
  const result = totp.verifyTotp(secret, inputCode, { nowMs });
  if (!result.ok) return { ok: false, reason: result.reason };

  const plainCodes = purpose === PURPOSES.ENROLL ? generateRecoveryCodes() : null;
  const { count } = await prisma.adminMfa.updateMany({
    where: { userId, version: record.version, pendingSecretEnc: record.pendingSecretEnc },
    data: {
      secretEnc: record.pendingSecretEnc,
      pendingSecretEnc: null,
      enrollPurpose: null,
      enabledAt: nowDate(),
      lastUsedStep: result.step,
      ...(plainCodes ? { recoveryCodeHashes: plainCodes.map(hashRecoveryCode) } : {}),
      version: { increment: 1 },
    },
  });
  if (!count) return { ok: false, reason: 'conflict' };
  return { ok: true, recoveryCodes: plainCodes };
}

// ─── Doğrulama ────────────────────────────────────────────────────────────────

/**
 * Etkin sırla TOTP doğrular; tekrar korumalıdır.
 * @returns {Promise<{ ok: true } | { ok: false, reason: 'format'|'mismatch'|'replay'|'not_enabled' }>}
 */
async function verifyUserTotp(userId, inputCode, { nowMs = Date.now() } = {}) {
  const record = await getMfaRecord(userId);
  if (!isEnabled(record)) return { ok: false, reason: 'not_enabled' };
  const secret = openSecret(record.secretEnc);

  const result = totp.verifyTotp(secret, inputCode, { nowMs, minStepExclusive: record.lastUsedStep });
  if (!result.ok) {
    // Pencerede eşleşen ama zaten kullanılmış adım → tekrar (log için ayırt edilir).
    if (result.reason === 'mismatch' && record.lastUsedStep !== null && record.lastUsedStep !== undefined
      && totp.verifyTotp(secret, inputCode, { nowMs }).ok) {
      return { ok: false, reason: 'replay' };
    }
    return result;
  }

  const { count } = await prisma.adminMfa.updateMany({
    where: {
      userId,
      secretEnc: record.secretEnc,
      OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: result.step } }],
    },
    data: { lastUsedStep: result.step, version: { increment: 1 } },
  });
  return count ? { ok: true } : { ok: false, reason: 'replay' };
}

/**
 * Kurtarma kodunu tüketir (tek kullanımlık).
 * @returns {Promise<{ ok: true, remaining: number } | { ok: false, reason: string }>}
 */
async function consumeRecoveryCode(userId, inputCode) {
  const hash = hashRecoveryCode(inputCode);
  if (!hash) return { ok: false, reason: 'format' };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const record = await getMfaRecord(userId);
    if (!isEnabled(record)) return { ok: false, reason: 'not_enabled' };
    const hashes = record.recoveryCodeHashes || [];
    if (!hashes.includes(hash)) return { ok: false, reason: 'mismatch' };

    const next = hashes.filter((h) => h !== hash);
    const { count } = await prisma.adminMfa.updateMany({
      where: { userId, version: record.version },
      data: { recoveryCodeHashes: next, version: { increment: 1 } },
    });
    if (count) return { ok: true, remaining: next.length };
    // Başka bir yazma araya girdi → güncel satırla yeniden dene.
  }
  return { ok: false, reason: 'conflict' };
}

/** Bütün kurtarma kodlarını yenisiyle değiştirir; düz metin kodlar yalnızca bu dönüşte. */
async function regenerateRecoveryCodes(userId) {
  const record = await getMfaRecord(userId);
  if (!isEnabled(record)) throw new HttpError(409, ERRORS.NOT_ENABLED);
  const codes = generateRecoveryCodes();
  await prisma.adminMfa.updateMany({
    where: { userId },
    data: { recoveryCodeHashes: codes.map(hashRecoveryCode), version: { increment: 1 } },
  });
  return codes;
}

/** Operasyon sıfırlaması (`admin:mfa-reset`): kaydı tamamen siler. @returns silinen satır */
async function deleteMfaRecord(userId) {
  const { count } = await prisma.adminMfa.deleteMany({ where: { userId } });
  return count;
}

module.exports = {
  PURPOSES,
  ERRORS,
  EMAIL_CODE_TTL_MS,
  EMAIL_CODE_MAX_ATTEMPTS,
  RECOVERY_CODE_COUNT,
  assertConfigured,
  getMfaRecord,
  isEnabled,
  mfaStatusForSession,
  recoveryCodesRemaining,
  getMfaSummary,
  issueEmailCode,
  discardEmailCode,
  confirmEmailCode,
  activatePendingSecret,
  verifyUserTotp,
  consumeRecoveryCode,
  regenerateRecoveryCodes,
  deleteMfaRecord,
};
