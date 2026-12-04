#!/usr/bin/env node
'use strict';

/**
 * Yeni ADMIN hesabı (issue #549; kaldırılan `POST /api/admin/seed` ucunun yerine) — YALNIZCA
 * sunucu kabuğundan (Railway) çalıştırılır.
 *
 *   npm run admin:create -- admin@ornek.com "Görünen Ad"
 *
 * Şifre argümanda ALINMAZ (komut geçmişine düşmesin): etkileşimli, ekrana yansımadan iki kez
 * sorulur; 8-128 karakter. Mevcut e-postada hata verir. `ADMIN_CREATED` güvenlik olayı yazar.
 * Çıkış kodları: 0 başarı · 1 kullanım/girdi hatası · 2 e-posta zaten kayıtlı · 3 beklenmeyen hata.
 * Ayrıntı: docs/ADMIN_OPERASYON.md
 */

require('dotenv').config();
const readline = require('readline');
const prisma = require('../src/utils/prisma');
const { createAdmin } = require('../src/services/adminOpsService');

const MESSAGES = {
  INVALID_EMAIL: 'Geçerli bir e-posta adresi verin.',
  INVALID_NAME: 'Görünen ad boş olamaz (en çok 100 karakter).',
  INVALID_PASSWORD: 'Şifre 8-128 karakter arasında olmalı.',
  EMAIL_EXISTS: 'Bu e-posta zaten kayıtlı. Hiçbir şey değiştirilmedi.',
  MISMATCH: 'Şifreler eşleşmiyor.',
};

/** Terminalde yankısız şifre okur. TTY yoksa (boru) tek satır okur. */
function askHidden(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output, terminal: !!input.isTTY });
    if (input.isTTY) {
      // Yazılan karakterleri ekrana basma.
      rl._writeToOutput = (s) => { if (s.includes(question)) output.write(question); };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (input.isTTY) output.write('\n');
      resolve(answer);
    });
  });
}

async function main(argv, { ask = askHidden } = {}) {
  const [, , email, ...nameParts] = argv;
  const displayName = nameParts.join(' ');
  if (!email || !displayName) {
    console.error('Kullanım: npm run admin:create -- <e-posta> "<görünen ad>"');
    return 1;
  }
  const password = await ask('Şifre: ');
  const again = await ask('Şifre (tekrar): ');
  if (password !== again) {
    console.error(`[admin:create] ${MESSAGES.MISMATCH}`);
    return 1;
  }
  const result = await createAdmin({ email, displayName, password });
  if (!result.ok) {
    console.error(`[admin:create] ${MESSAGES[result.code] || result.code}`);
    return result.code === 'EMAIL_EXISTS' ? 2 : 1;
  }
  console.log(`[admin:create] ADMIN oluşturuldu: ${result.user.email}. İlk web girişinde iki adımlı doğrulama kurulacak.`);
  return 0;
}

if (require.main === module) {
  main(process.argv)
    .then((code) => { process.exitCode = code; })
    .catch((err) => { console.error('[admin:create] Beklenmeyen hata:', err.message); process.exitCode = 3; })
    .finally(() => prisma.$disconnect().catch(() => {}));
}

module.exports = { main };
