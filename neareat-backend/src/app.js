require('dotenv').config();
const prisma = require('./utils/prisma');
const { getRedis } = require('./services/redis');

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason?.message || reason);
});

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const { compressionOptions } = require('./middleware/compressionConfig');
const { renderAppLinkPage } = require('./utils/appLinkPage');
const { buildAllowedOrigins, getPublicWebOrigin } = require('./config/webOrigin');
const { createPanelRouter } = require('./routes/panel');

const authRoutes = require('./routes/auth');
const restaurantRoutes = require('./routes/restaurants');
const placesRoutes = require('./routes/places');
const searchHistoryRoutes = require('./routes/searchHistory');
const analyticsRoutes = require('./routes/analytics');
const checkinRoutes = require('./routes/checkin');
const diaryRoutes = require('./routes/diary');
const favoriteRoutes = require('./routes/favorites');
const reviewRoutes = require('./routes/reviews');
const subscriptionRoutes = require('./routes/subscriptions');
const notificationRoutes = require('./routes/notifications');
const messageRoutes = require('./routes/messages');
const profileRoutes = require('./routes/profile');
const socialRoutes = require('./routes/social');
const collectionRoutes = require('./routes/collections');
const restaurantAccountRoutes = require('./routes/restaurantAccount');
const adminRoutes = require('./routes/admin');
const reservationRoutes = require('./routes/reservations');
const logRoutes = require('./routes/logs');
const mealGroupRoutes = require('./routes/mealGroups');
const recommendationRoutes = require('./routes/recommendations');
const referralRoutes = require('./routes/referral');
const placeRequestRoutes = require('./routes/placeRequests');
const webhookRoutes = require('./routes/webhooks');
const errorHandler = require('./middleware/errorHandler');
const requestId = require('./middleware/requestId');
const sanitize = require('./middleware/sanitize');
const metricsMiddleware = require('./middleware/metrics');
const { snapshot, evaluateAlarms } = require('./services/metrics');
const { logSecurityEvent, EVENTS } = require('./middleware/securityLogger');
const { isShuttingDown, setShuttingDown } = require('./utils/readiness');
const { scheduleReservationReminders } = require('./jobs/reservationReminders');
const { scheduleSmartNotifications } = require('./jobs/smartNotifications');
const { scheduleFeedbackAggregation } = require('./jobs/feedbackAggregator');
const { scheduleFriendSuggestions } = require('./jobs/friendSuggestions');
const { scheduleNotificationCleanup } = require('./jobs/notificationCleanup');
const { scheduleSeasonReset } = require('./jobs/seasonReset');
const { scheduleSubscriptionReminders } = require('./jobs/subscriptionReminders');
const { scheduleWebSessionCleanup } = require('./jobs/webSessionCleanup');

const app = express();

// Railway / reverse proxy arkasında X-Forwarded-For'a güven
app.set('trust proxy', 1);

// ─── İstek izleme — tüm diğer middleware'lerden önce ────────────────────────
app.use(requestId);

// ─── Metrik toplama (S16-2) — tüm pipeline'ı kapsasın diye en başta ─────────
app.use(metricsMiddleware);

// ─── Güvenlik başlıkları ─────────────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false,          // REST API, HTML serve etmiyor
  crossOriginResourcePolicy: { policy: 'cross-origin' }, // Mobil istemciler
  hsts: {
    maxAge: 31536000,                    // 1 yıl HTTPS zorlaması
    includeSubDomains: true,
    preload: true,
  },
  referrerPolicy: { policy: 'no-referrer' },
  noSniff: true,
  frameguard: { action: 'deny' },
}));

// CORS: React Native mobil istemciler Origin header göndermez, web erişimini kısıtla
// #525: PUBLIC_WEB_ORIGIN (web paneli) listeye otomatik eklenir — tarayıcı aynı origin
// POST'ta da Origin gönderdiği için eklenmezse panel kendi API'sine yazamaz.
const allowedOrigins = buildAllowedOrigins(process.env);

app.use(cors({
  origin: (origin, callback) => {
    // Origin yoksa → native mobil istek, izin ver
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    // 403 (5xx değil): yabancı origin denemesi istemci hatasıdır; errorHandler 5xx'i
    // Sentry'ye ve hata oranı metriğine yazdığı için 500 her çapraz site denemesini alarm
    // gürültüsüne çeviriyordu (#525 test notu). İstek yine İŞLENMEZ.
    const err = new Error('CORS policy: bu origin\'e izin verilmiyor');
    err.status = 403;
    err.code = 'CORS_REJECTED';
    callback(err);
  },
  credentials: true,
  exposedHeaders: ['X-Request-ID', 'X-RateLimit-Limit-User', 'X-RateLimit-Remaining-User'],
}));

// ─── Yanıt sıkıştırma (S16-1) — gzip; SSE akışları muaf (compressionConfig) ──
app.use(compression(compressionOptions));

// ─── HTTP loglama (request ID dahil) ────────────────────────────────────────
morgan.token('id', (req) => req.id);
const morganFormat = process.env.NODE_ENV === 'production'
  ? ':id :remote-addr :method :url :status :res[content-length] - :response-time ms'
  : ':id :method :url :status - :response-time ms';
app.use(morgan(morganFormat));

// Auth endpoint'leri için sıkı rate limiting (brute force koruması)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 dakika
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Çok fazla istek gönderildi, 15 dakika sonra tekrar deneyin' },
});

// Genel API rate limiting
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 dakika
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Çok fazla istek gönderildi, lütfen bekleyin' },
});

// Admin login için ekstra sıkı IP-bazlı limit (brute-force koruması, S12-6).
// Tek admin hesabı olduğundan düşük eşik yeterli; hesap bazlı kilit controller'da.
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 dakika
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Çok fazla giriş denemesi, 15 dakika sonra tekrar deneyin', code: 'RATE_LIMITED' },
});

// authLimiter yalnızca KİMLİK BİLGİSİ alan POST uçlarına (#534 düzeltme turu, madde 3).
// Önceden bütün `/api/auth` altındaydı: panelin her sayfa yüklemesinde çağırdığı
// `GET /web/session` aynı 20'lik kovayı tüketip geçerli oturumu 429'a düşürüyordu.
// Oturum/çıkış/`me` gibi uçlar genel `apiLimiter` (120/dk) altında kalır.
const CREDENTIAL_POST_PATHS = [
  '/api/auth/login',
  '/api/auth/login/email',
  '/api/auth/register',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/auth/verify-email',
  '/api/auth/web/login',
  '/api/auth/web/google',
  '/api/restaurant-account/register',
];
app.post(CREDENTIAL_POST_PATHS, authLimiter);
// #561: IP sınırı YALNIZCA şifre adımlarına (mobil + web). 2FA/kurulum uçları (`/login/web/mfa*`)
// kendi sayaçlarıyla korunur (oturum başına 5, hesap başına 10/15 dk, e-posta kodu 5 deneme +
// saatlik gönderim sınırı); önek eşleşmesiyle aynı 10'luk kovayı paylaşmaları meşru bir ilk
// kurulumu + birkaç yazım hatasını 15 dk kilitliyordu.
app.post(['/api/admin/login', '/api/admin/login/web'], adminLoginLimiter);
app.use('/api', apiLimiter);

// Auth endpoint'leri küçük body, profil/fotoğraf yüklemeleri büyük olabilir
app.use('/api/auth', express.json({ limit: '10kb' }));
// Admin giriş/2FA uçları (#548) yalnızca kısa alanlar alır.
app.use('/api/admin/login', express.json({ limit: '10kb' }));
// #550: vergi levhası 5 MB'a kadar (JPEG/PNG/PDF) — base64 ~%33 büyütür; 5 MB'lık bir levhanın
// sınırı genel 5 MB gövde sınırına takılıp 413 yerine anlaşılır 400 alabilmesi için bu uçta 7 MB.
app.post('/api/restaurant-account/register', express.json({ limit: '7mb' }));
app.use(express.json({ limit: '5mb' }));

// ─── Input sanitizasyonu — body parse'dan hemen sonra ───────────────────────
app.use(sanitize);

app.get('/health', async (_req, res) => {
  // S16-8 — drain sırasında 503: yük dengeleyici yeni isteği başka replikaya yönlendirsin.
  if (isShuttingDown()) {
    return res.status(503).json({ status: 'shutting_down' });
  }
  try {
    await prisma.$queryRaw`SELECT 1`;
    const redisOk = await getRedis().ping().catch(() => null);
    res.json({ status: 'ok', db: true, redis: !!redisOk, uptime: Math.floor(process.uptime()) });
  } catch (err) {
    res.status(503).json({ status: 'unhealthy', db: false, error: err.message });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/restaurants', restaurantRoutes);
app.use('/api/places', placesRoutes);
app.use('/api/search-history', searchHistoryRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/checkin', checkinRoutes);
app.use('/api/diary', diaryRoutes);
app.use('/api/favorites', favoriteRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/social', socialRoutes);
app.use('/api/collections', collectionRoutes);
app.use('/api/restaurant-account', restaurantAccountRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/reservations', reservationRoutes);
app.use('/api/logs', logRoutes);
app.use('/api/meal-groups', mealGroupRoutes);
app.use('/api/recommendations', recommendationRoutes);
app.use('/api/referral', referralRoutes);
app.use('/api/place-requests', placeRequestRoutes);

// Google Cloud Pub/Sub push — JWT auth yok, Google imzasıyla korunur
app.use('/webhooks', webhookRoutes);

// Email linklerinden gelen deep link yönlendirmeleri.
// Email istemcileri (özellikle Gmail in-app tarayıcı) çıplak neareat:// redirect'ini
// bloke edebiliyor; bunun yerine markalı bir ara sayfa: deep link'i otomatik dener,
// "Uygulamada Aç" butonu sunar ve uygulama yoksa Play Store'a düşürür.
app.get('/verify-email', (req, res) => {
  const { token } = req.query;
  if (!token) return res.status(400).send('Token eksik');
  res.set('Content-Type', 'text/html; charset=utf-8').send(renderAppLinkPage({
    deepLink: `neareat://verify-email?token=${encodeURIComponent(token)}`,
    title: 'E-postanı doğrula',
    message: 'Hesabını doğrulamak için Eatlas uygulamasını açıyoruz.',
  }));
});

app.get('/reset-password', (req, res) => {
  const { token } = req.query;
  if (!token) return res.status(400).send('Token eksik');
  res.set('Content-Type', 'text/html; charset=utf-8').send(renderAppLinkPage({
    deepLink: `neareat://reset-password?token=${encodeURIComponent(token)}`,
    title: 'Şifreni sıfırla',
    message: 'Yeni şifreni belirlemek için Eatlas uygulamasını açıyoruz.',
  }));
});

// Panel alan adının (PUBLIC_WEB_ORIGIN, ör. https://panel.eatlastr.com) KÖKÜ panele yönlenir:
// kullanıcı adres çubuğuna yalnızca alan adını yazar. Aynı servis API'yi de bu ve Railway
// alan adında sunduğu için karar Host'a göre verilir; panel dışı host'larda kök eskisi gibi 404.
app.get('/', (req, res, next) => {
  const origin = getPublicWebOrigin();
  if (origin && req.hostname === new URL(origin).hostname) return res.redirect(302, '/panel/');
  return next();
});

// Web paneli (#526): Vite SPA `web/dist`'ten aynı origin'de, kendi CSP'siyle. `web/dist`
// yoksa (derlenmemiş ortam) `/panel` 503 döner, geri kalan her şey normal çalışır.
app.use('/panel', createPanelRouter());

app.use(errorHandler);

// Jest paralel worker'ları aynı app.js'i require ettiğinde port 3000 çakışmasın diye
// (ve cron'lar test ortamında schedule olmasın diye) listen + shutdown'ı test modunda atla.
// supertest, request(app) ile kendi geçici portunu açtığı için listen'a ihtiyaç duymaz.
if (process.env.NODE_ENV !== 'test') {
  // Fail-closed env doğrulaması (S12-2): yanlış yapılandırılmış üretim örneği
  // başlamamalı (örn. eksik TOKEN_HASH_SECRET → taklit edilebilir token'lar).
  require('./config/validateEnv').assertEnvOrExit();

  const PORT = process.env.PORT || 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`NearEat API → http://0.0.0.0:${PORT}  (ağdan: http://192.168.1.117:${PORT})`);
    scheduleReservationReminders();
    scheduleSmartNotifications();
    scheduleFeedbackAggregation();
    scheduleFriendSuggestions();
    scheduleNotificationCleanup();
    scheduleSeasonReset();
    scheduleSubscriptionReminders();
    scheduleWebSessionCleanup();
  });

  // Keep-alive (S16-1): keepAliveTimeout < headersTimeout olmalı. Aksi halde Node,
  // reverse proxy (Railway) hâlâ kullanacakken bağlantıyı kapatıp ara sıra 502
  // üretebilir. Proxy idle timeout'undan biraz yüksek tutulur.
  server.keepAliveTimeout = 61_000;
  server.headersTimeout = 65_000;

  // Metrik alarm taraması (S16-2): periyodik olarak eşik aşımlarını securityLogger
  // (→ Sentry, DSN varsa) üzerinden raporlar. unref() → süreç kapanışını engellemez.
  const ALARM_INTERVAL_MS = parseInt(process.env.METRICS_ALARM_INTERVAL_MS || '60000', 10);
  if (ALARM_INTERVAL_MS > 0) {
    setInterval(() => {
      try {
        for (const breach of evaluateAlarms(snapshot())) {
          logSecurityEvent(EVENTS.METRICS_ALARM, breach);
        }
      } catch { /* metrik alarmı uygulamayı asla bozmamalı */ }
    }, ALARM_INTERVAL_MS).unref();
  }

  // Graceful shutdown — açık bağlantıları düzgün kapat
  function gracefulShutdown(signal) {
    console.log(`${signal} received — shutting down gracefully`);
    // S16-8 — önce readiness'i kapat: /health 503 döner, LB drain'e geçer.
    setShuttingDown(true);
    server.close(async () => {
      try {
        await prisma.$disconnect();
        const redis = getRedis();
        if (redis.status === 'ready') await redis.quit();
      } catch { /* ignore */ }
      console.log('Server closed');
      process.exit(0);
    });
    // 10 saniye içinde kapanmazsa zorla kapat
    setTimeout(() => process.exit(1), 10000);
  }
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

module.exports = app;
