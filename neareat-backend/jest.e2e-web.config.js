'use strict';

/**
 * Web paneli E2E (#533) — GERÇEK tarayıcı + GERÇEK Postgres + derlenmiş panel.
 *
 * `jest.e2e.config.js` (arayüzsüz yolculuklar) ile aynı altyapıyı paylaşır: aynı env,
 * aynı dış servis sahteleri, aynı "adında test olmayan veritabanını reddet" kilidi
 * (globalSetup) ve testler arası TRUNCATE. Ayrı bir yapılandırma olmasının nedeni:
 *  - Tarayıcı (Chromium) ve derlenmiş panel (`web/dist`) ister → mevcut `backend-e2e`
 *    job'ını bu bağımlılıklara mahkûm etmemek için ayrı CI job'ında (`web-e2e`) koşar.
 *  - Dosya uzantısı `.browser.js`: `jest.e2e.config.js`'in `*.e2e.js` deseni ve hızlı
 *    paketin `*.test.js` deseni bu dosyaları YAKALAMAZ → mevcut paketler ve test sayıları
 *    değişmez.
 */

const base = require('./jest.e2e.config');

module.exports = {
  ...base,
  testMatch: ['**/tests/e2e/web/**/*.browser.js'],
  // Tarayıcı açılışı + gerçek ekran akışı arayüzsüz yolculuklardan yavaştır.
  testTimeout: 120000,
};
