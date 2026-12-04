// Güvenlik olaylarını yapılandırılmış formatta loglar + (S14-B3) Sentry'ye iletir.

const { captureSecurityEvent } = require('../services/sentry');
const { getRequestId } = require('../utils/requestContext'); // S21-2

const EVENTS = {
  AUTH_FAILED: 'AUTH_FAILED',
  SUSPENDED_ACCESS: 'SUSPENDED_ACCESS',
  SEED_BLOCKED: 'SEED_BLOCKED',
  RATE_LIMIT_HIT: 'RATE_LIMIT_HIT',
  IAP_REJECTED: 'IAP_REJECTED',
  ADMIN_LOGIN_LOCKED: 'ADMIN_LOGIN_LOCKED',
  METRICS_ALARM: 'METRICS_ALARM',
  // Google girişi, e-postası DOĞRULANMAMIŞ mevcut bir hesaba bağlandı ve o hesabın
  // şifre kimlik bilgisi iptal edildi (ön-kayıtla hesap devralma önlemi).
  ACCOUNT_LINK_PASSWORD_REVOKED: 'ACCOUNT_LINK_PASSWORD_REVOKED',
  // Web paneli (#525): çerezle gelen yazma isteği CSRF token'ı ya da Origin kontrolünden geçemedi.
  WEB_CSRF_REJECTED: 'WEB_CSRF_REJECTED',
  // Kullanıcının web oturumları iptal edilemedi (şifre sıfırlama/askı/bağlama sonrası) —
  // çalınmış bir oturum yaşamaya devam edebilir; Sentry'de görünmeli.
  WEB_SESSION_REVOKE_FAILED: 'WEB_SESSION_REVOKE_FAILED',
  // E-posta bazlı başarısız giriş sayacı eşiği aştı (#534 düzeltme turu, madde 4).
  LOGIN_ACCOUNT_LOCKED: 'LOGIN_ACCOUNT_LOCKED',
  // ─── Admin web paneli + 2FA (Faz 2, #546-#549) ─────────────────────────────
  // Olay gövdelerinde sır, TOTP/kurtarma/e-posta kodu ve şifre YOKTUR (testle sabitlendi).
  ADMIN_WEB_LOGIN: 'ADMIN_WEB_LOGIN',                     // şifre adımı başarılı
  ADMIN_MFA_VERIFIED: 'ADMIN_MFA_VERIFIED',               // 2FA adımı başarılı (method: totp|recovery)
  ADMIN_MFA_FAILED: 'ADMIN_MFA_FAILED',                   // hatalı TOTP/kurtarma kodu
  ADMIN_MFA_RECOVERY_USED: 'ADMIN_MFA_RECOVERY_USED',     // kurtarma kodu tüketildi (remaining)
  ADMIN_MFA_ENROLLED: 'ADMIN_MFA_ENROLLED',               // 2FA etkinleşti (purpose: ENROLL|REENROLL)
  ADMIN_MFA_RECOVERY_REGENERATED: 'ADMIN_MFA_RECOVERY_REGENERATED',
  ADMIN_MFA_EMAIL_CODE_SENT: 'ADMIN_MFA_EMAIL_CODE_SENT', // kayıt e-posta kodu gönderildi
  ADMIN_MFA_SECRET_UNREADABLE: 'ADMIN_MFA_SECRET_UNREADABLE', // sır çözülemedi (anahtar değişmiş?)
  ADMIN_MFA_RESET: 'ADMIN_MFA_RESET',                     // `admin:mfa-reset` operasyon komutu
  ADMIN_MFA_GATE_REJECTED: 'ADMIN_MFA_GATE_REJECTED',     // çerezli admin isteği 2FA'sız geldi
  ADMIN_BEARER_REJECTED: 'ADMIN_BEARER_REJECTED',         // ADMIN_WEB_ONLY açıkken Bearer admin isteği
  ADMIN_ACTION: 'ADMIN_ACTION',                           // admin işlemi denetim kaydı (#549)
  ADMIN_CREATED: 'ADMIN_CREATED',                         // `admin:create` operasyon komutu
};

// Güvenlik olaylarını (başarısız giriş, askıya alınmış erişim, rate-limit, IAP reddi vb.)
// yapılandırılmış JSON olarak loglar. Tek noktada toplanır → ileride Sentry/Datadog/Slack'e
// kolayca yönlendirilebilir.
function logSecurityEvent(event, details = {}) {
  // S21-2 — çıktı BİÇİMİ kasıtlı olarak değiştirilmedi: `console.warn('[SECURITY]', <json>)`
  // sözleşmesi testlerle sabitlenmiş ve dışarıdan ayrıştırılıyor olabilir. Yalnızca İÇERİK
  // zenginleştirildi: çağıran açıkça geçmediyse requestId istek bağlamından eklenir.
  const contextRequestId = getRequestId();
  const entry = {
    timestamp: new Date().toISOString(),
    event,
    ...(contextRequestId ? { requestId: contextRequestId } : {}),
    ...details, // çağıranın açık değeri bağlamdakini ezer
  };
  console.warn('[SECURITY]', JSON.stringify(entry));
  captureSecurityEvent(event, details); // DSN yoksa no-op
}

module.exports = { logSecurityEvent, EVENTS };
