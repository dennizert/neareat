'use strict';

/**
 * Sunucu kabuğundan çalışan admin operasyon komutlarının çekirdeği (Faz 2 kararları, #546/#549).
 * Komut sarmalayıcıları: `scripts/admin-mfa-reset.js`, `scripts/admin-create.js`.
 *
 * Bunlar HTTP ucu DEĞİLDİR ve olmamalıdır: 2FA sıfırlama ve admin oluşturma yalnızca Railway
 * kabuğuna erişimi olan kişi tarafından yapılabilir (web'den self-servis yol yok — e-posta tek
 * başına 2FA'yı atlatmamalı; internete açık "admin yarat" ucu kaldırıldı).
 *
 * Hata fırlatmak yerine `{ ok:false, code }` döner → komut çıkış kodunu buna göre seçer.
 */

const bcrypt = require('bcryptjs');
const prisma = require('../utils/prisma');
const { logSecurityEvent, EVENTS } = require('../middleware/securityLogger');
const { revokeAllWebSessions } = require('./webSessionService');
const { deleteMfaRecord } = require('./adminMfaService');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/**
 * `admin:mfa-reset <e-posta>`: ADMIN hesabının 2FA kaydını siler ve bütün web oturumlarını
 * iptal eder. ADMIN olmayan / bulunmayan e-postada HİÇBİR ŞEY değiştirmez.
 * @returns {Promise<{ ok: true, mfaDeleted: number, sessionsRevoked: number|null }
 *   | { ok: false, code: 'INVALID_EMAIL'|'NOT_FOUND'|'NOT_ADMIN' }>}
 */
async function resetAdminMfa(rawEmail) {
  const email = normalizeEmail(rawEmail);
  if (!EMAIL_RE.test(email)) return { ok: false, code: 'INVALID_EMAIL' };
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true } });
  if (!user) return { ok: false, code: 'NOT_FOUND' };
  if (user.role !== 'ADMIN') return { ok: false, code: 'NOT_ADMIN' };

  const mfaDeleted = await deleteMfaRecord(user.id);
  const sessionsRevoked = await revokeAllWebSessions(user.id, 'admin_mfa_reset');
  logSecurityEvent(EVENTS.ADMIN_MFA_RESET, {
    userId: user.id, source: 'cli', mfaDeleted, sessionsRevoked,
  });
  return { ok: true, mfaDeleted, sessionsRevoked };
}

/**
 * `admin:create <e-posta> <görünen ad>`: yeni ADMIN hesabı. Şifre ARGÜMANDA ALINMAZ (komut
 * geçmişine düşmesin) — sarmalayıcı etkileşimli sorar.
 * @returns {Promise<{ ok: true, user: { id: string, email: string } }
 *   | { ok: false, code: 'INVALID_EMAIL'|'INVALID_NAME'|'INVALID_PASSWORD'|'EMAIL_EXISTS' }>}
 */
async function createAdmin({ email: rawEmail, displayName, password }) {
  const email = normalizeEmail(rawEmail);
  const name = String(displayName || '').trim();
  if (!EMAIL_RE.test(email)) return { ok: false, code: 'INVALID_EMAIL' };
  if (!name || name.length > 100) return { ok: false, code: 'INVALID_NAME' };
  // Mevcut şifre kuralıyla aynı (register/reset-password): 8-128 karakter.
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return { ok: false, code: 'INVALID_PASSWORD' };
  }

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return { ok: false, code: 'EMAIL_EXISTS' };

  const passwordHash = await bcrypt.hash(password, 12);
  const user = await prisma.user.create({
    data: {
      email, displayName: name, passwordHash, authProvider: 'email', role: 'ADMIN', emailVerified: true,
    },
    select: { id: true, email: true },
  });
  logSecurityEvent(EVENTS.ADMIN_CREATED, { userId: user.id, source: 'cli' });
  return { ok: true, user };
}

module.exports = { resetAdminMfa, createAdmin, normalizeEmail };
