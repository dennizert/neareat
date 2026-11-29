'use strict';

/**
 * Süresi dolmuş web oturumu satırlarının günlük temizliği (#534 düzeltme turu, madde 9).
 *
 * Oturum satırları normalde çerez geri geldiğinde ya da çıkışta silinir. Tarayıcının kendisinin
 * düşürdüğü (14 gün sonra) çerezlerin satırları hiç geri dönmeyeceği için sonsuza kadar
 * kalırdı. Her gün 03:30 (Türkiye) boşta VEYA mutlak süresi geçmiş satırlar silinir.
 * `withCronLock` → çok replikada tek replika çalıştırır (S16-6).
 */

const cron = require('node-cron');
const prisma = require('../utils/prisma');
const { withCronLock } = require('../services/cronLock');

/** @returns {Promise<number>} silinen satır sayısı (hata: 0) */
async function runWebSessionCleanup(now = new Date(Date.now())) {
  try {
    const { count } = await prisma.webSession.deleteMany({
      where: {
        OR: [
          { absoluteExpiresAt: { lt: now } },
          { idleExpiresAt: { lt: now } },
          { revokedAt: { not: null } },
        ],
      },
    });
    console.log(`[webSessionCleanup] ${count} süresi dolmuş web oturumu silindi`);
    return count;
  } catch (err) {
    console.error('[webSessionCleanup] hata:', err.message);
    return 0;
  }
}

function scheduleWebSessionCleanup() {
  cron.schedule('30 3 * * *', () => withCronLock('webSessionCleanup', runWebSessionCleanup), {
    timezone: 'Europe/Istanbul',
  });
  console.log('[webSessionCleanup] Günlük temizlik planlandı (03:30 Istanbul)');
}

module.exports = { runWebSessionCleanup, scheduleWebSessionCleanup };
