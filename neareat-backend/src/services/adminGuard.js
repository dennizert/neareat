'use strict';

/**
 * Son etkin yönetici koruması (#549 V4, düzeltme turu O2). Panel tek admin hesabıyla
 * yönetiliyor; son etkin admin askıya alınır ya da silinirse kimse panele giremez ve çözüm
 * yalnızca DB'ye elle müdahaledir.
 *
 * Uygulandığı yerler: `adminService.suspendUser`, `adminService.handleReport('suspend')`,
 * `DELETE /api/auth/account` (hedef ADMIN ise).
 *
 * YARIŞ: "başka etkin admin var mı?" kontrolü ile güncelleme arasında iki admin birbirini aynı
 * anda askıya alırsa ikisi de "1 etkin admin daha var" görür ve sonunda hiç kalmaz. Bu yüzden
 * kontrol + yazma tek transaction'da, işlem düzeyinde bir Postgres advisory kilidi altında
 * yapılır: bütün "admin'i etkisizleştir" işlemleri sıraya girer. Kilit transaction bitince
 * kendiliğinden bırakılır (`pg_advisory_xact_lock`).
 */

const prisma = require('../utils/prisma');
const { HttpError } = require('../utils/httpError');

// Sabit, uygulamaya özgü kilit anahtarı (bigint). Başka bir advisory kilit kullanılmıyor.
const ADMIN_DEACTIVATION_LOCK_KEY = 4_740_201_159;

const LAST_ADMIN = Object.freeze({
  suspend: { error: 'Son etkin yönetici hesabı askıya alınamaz.', code: 'LAST_ACTIVE_ADMIN' },
  delete: { error: 'Son etkin yönetici hesabı silinemez. Önce başka bir yönetici hesabı oluşturun.', code: 'LAST_ACTIVE_ADMIN' },
});

/** Hedef ADMIN mi? (rol değişikliği nadir; kilit dışında okunması kabul) */
async function isAdmin(userId) {
  const row = await prisma.user.findFirst({ where: { id: userId, role: 'ADMIN' }, select: { id: true } });
  return !!row;
}

/**
 * Kilit altında: hedef dışında en az bir etkin admin yoksa 400 fırlatır, varsa `write(tx)`
 * çalıştırır ve sonucunu döner.
 * @param {string} targetId
 * @param {'suspend'|'delete'} kind
 * @param {(tx: object) => Promise<any>} write
 */
async function deactivateAdminSafely(targetId, kind, write) {
  return prisma.$transaction(async (tx) => {
    // $executeRaw: fonksiyon `void` döner, $queryRaw onu seriyle çözemez (gerçek DB ile doğrulandı).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_DEACTIVATION_LOCK_KEY}::bigint)`;
    const others = await tx.user.count({
      where: { role: 'ADMIN', isSuspended: false, id: { not: targetId } },
    });
    if (!others) throw new HttpError(400, LAST_ADMIN[kind]);
    return write(tx);
  });
}

module.exports = { LAST_ADMIN, ADMIN_DEACTIVATION_LOCK_KEY, isAdmin, deactivateAdminSafely };
