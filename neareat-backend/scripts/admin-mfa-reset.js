#!/usr/bin/env node
'use strict';

/**
 * Admin 2FA sıfırlama (issue #546) — YALNIZCA sunucu kabuğundan (Railway) çalıştırılır.
 *
 *   npm run admin:mfa-reset -- admin@ornek.com
 *
 * Yapar: ADMIN hesabının 2FA kaydını siler, bütün web oturumlarını iptal eder,
 * `ADMIN_MFA_RESET` güvenlik olayı yazar. Admin sonraki web girişinde 2FA'yı baştan kurar.
 * Çıkış kodları: 0 başarı · 1 kullanım hatası · 2 hesap bulunamadı / ADMIN değil · 3 beklenmeyen hata.
 * Ayrıntı: docs/ADMIN_OPERASYON.md
 */

require('dotenv').config();
const prisma = require('../src/utils/prisma');
const { resetAdminMfa } = require('../src/services/adminOpsService');

const MESSAGES = {
  INVALID_EMAIL: 'Geçerli bir e-posta adresi verin.',
  NOT_FOUND: 'Bu e-postayla bir hesap bulunamadı. Hiçbir şey değiştirilmedi.',
  NOT_ADMIN: 'Bu hesap ADMIN değil. Hiçbir şey değiştirilmedi.',
};

async function main(argv) {
  const email = argv[2];
  if (!email) {
    console.error('Kullanım: npm run admin:mfa-reset -- <e-posta>');
    return 1;
  }
  const result = await resetAdminMfa(email);
  if (!result.ok) {
    console.error(`[admin:mfa-reset] ${MESSAGES[result.code] || result.code}`);
    return result.code === 'INVALID_EMAIL' ? 1 : 2;
  }
  console.log(`[admin:mfa-reset] 2FA kaydı silindi (${result.mfaDeleted}), web oturumları iptal edildi (${result.sessionsRevoked ?? 'iptal başarısız — logları kontrol edin'}).`);
  console.log('[admin:mfa-reset] Admin sonraki web girişinde iki adımlı doğrulamayı yeniden kuracak.');
  return result.sessionsRevoked === null ? 3 : 0;
}

if (require.main === module) {
  main(process.argv)
    .then((code) => { process.exitCode = code; })
    .catch((err) => { console.error('[admin:mfa-reset] Beklenmeyen hata:', err.message); process.exitCode = 3; })
    .finally(() => prisma.$disconnect().catch(() => {}));
}

module.exports = { main };
