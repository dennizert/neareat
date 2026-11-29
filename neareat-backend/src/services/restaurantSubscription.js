'use strict';

// S19-1: Restoran tarafı tek-tip zorunlu ücretli modele geçti (premium/free ayrımı kalktı).
// Onay anında 1 aylık (30 gün) ÜCRETSIZ TRIAL açılır; trial sonunda ödeme yoksa restoran pasifleşir.
// Aylık ücret 1.499,99 TL (gerçek tahsilat ödeme sağlayıcısında; kod yalnızca gösterim metnini tutar).

const prisma = require('../utils/prisma');
const logger = require('../utils/logger'); // S21-2

const RESTAURANT_TRIAL_DAYS = parseInt(process.env.RESTAURANT_TRIAL_DAYS || '30', 10);
// Dokümantasyon/fallback metin — gerçek tahsilat Play Console'da.
const RESTAURANT_MONTHLY_PRICE_TEXT = '1.499,99';

/** Trial bitiş zamanı (now + RESTAURANT_TRIAL_DAYS gün). Saf. */
function trialExpiry(now = new Date()) {
  return new Date(now.getTime() + RESTAURANT_TRIAL_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * Restoran onaylandığında 1 aylık (30 gün) trial aboneliği başlatır. Yalnızca abonelik YOKSA
 * oluşturur (mevcut aktif/ödenmiş aboneliği EZMEZ → idempotent, tekrar onay güvenli).
 * Best-effort: hata yutulur (onay akışını bloklamasın).
 * @returns {Promise<{ created: boolean }>}
 */
async function startTrialForRestaurant(userId, now = new Date()) {
  try {
    const existing = await prisma.subscription.findUnique({ where: { userId } });
    if (existing) return { created: false };
    await prisma.subscription.create({
      data: {
        userId,
        planType: 'monthly',
        status: 'trial',
        startedAt: now,
        expiresAt: trialExpiry(now),
      },
    });
    return { created: true };
  } catch (err) {
    logger.error('[restaurantSubscription] trial başlatma hatası', { error: err.message });
    return { created: false, error: err.message };
  }
}

module.exports = {
  RESTAURANT_TRIAL_DAYS,
  RESTAURANT_MONTHLY_PRICE_TEXT,
  trialExpiry,
  startTrialForRestaurant,
};
