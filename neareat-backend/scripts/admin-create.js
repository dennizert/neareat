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
  NO_INPUT: 'Şifre okunamadı (girdi bitti). Borudan veriyorsanız iki satır gönderin: şifre ve tekrarı.',
};

/**
 * Şifre soran yardımcı. TEK readline arayüzü kullanır: borudan (`printf 'p\np\n' |`) gelen
 * satırlar ilk soruda birden tüketilse de kuyrukta bekler ve sıradaki soruya verilir (her soru
 * için yeni arayüz açmak ikinci satırı kaybediyordu). TTY'de yazılanlar ekrana yansımaz.
 * Girdi biterse (EOF) cevap `null` olur → çağıran açık hata + sıfırdan farklı çıkış kodu verir.
 */
function createPrompter({ input = process.stdin, output = process.stdout } = {}) {
  const isTTY = !!input.isTTY;
  const rl = readline.createInterface({ input, output: isTTY ? output : undefined, terminal: isTTY });
  const lines = [];
  const waiting = [];
  let closed = false;
  let muted = false;
  if (isTTY) {
    const write = rl._writeToOutput.bind(rl);
    rl._writeToOutput = (s) => { if (!muted) write(s); };
  }
  rl.on('line', (line) => {
    if (waiting.length) waiting.shift()(line);
    else lines.push(line);
  });
  rl.on('close', () => {
    closed = true;
    while (waiting.length) waiting.shift()(null);
  });
  return {
    ask(question) {
      if (isTTY) output.write(question);
      if (lines.length) return Promise.resolve(lines.shift());
      if (closed) return Promise.resolve(null);
      muted = true;
      return new Promise((resolve) => waiting.push((v) => {
        muted = false;
        if (isTTY) output.write('\n');
        resolve(v);
      }));
    },
    close() { rl.close(); },
  };
}

async function main(argv, { ask, input, output } = {}) {
  const [, , email, ...nameParts] = argv;
  const displayName = nameParts.join(' ');
  if (!email || !displayName) {
    console.error('Kullanım: npm run admin:create -- <e-posta> "<görünen ad>"');
    return 1;
  }
  const prompter = ask ? null : createPrompter({ input, output });
  const askFn = ask || prompter.ask;
  let password;
  let again;
  try {
    password = await askFn('Şifre: ');
    again = await askFn('Şifre (tekrar): ');
  } finally {
    if (prompter) prompter.close();
  }
  if (typeof password !== 'string' || typeof again !== 'string') {
    console.error(`[admin:create] ${MESSAGES.NO_INPUT}`);
    return 1;
  }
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

module.exports = { main, createPrompter };
