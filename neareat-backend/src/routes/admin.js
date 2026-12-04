const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth');
const validate = require('../middleware/validate');
const { requireAdmin } = require('../middleware/roles');
const { requireAdminMfa, adminWebOnlyGuard } = require('../middleware/adminGate');
const { requireWebOrigin, requireWebSession } = require('../middleware/webSession');
const {
  loginEmailSchema, adminMfaVerifySchema, adminEmailCodeSchema, adminTotpSchema, adminEnrollStartSchema,
} = require('../validation/schemas');
const {
  adminLogin, getPendingRestaurants, getRestaurantDetail, getTaxCertificate, getTaxCertificateFile,
  approveRestaurant, rejectRestaurant, getPlatformStats,
  getUsers, suspendUser, unsuspendUser,
  deleteReview, getFlaggedReviews, listSubscriptions, getBadgeCounts,
  getReports, handleReport, triggerFriendSuggestions, triggerNotificationCleanup, triggerSeasonReset,
  getMetrics,
} = require('../controllers/adminController');
const web = require('../controllers/adminWebAuthController');
const { listRequests, reviewRequest } = require('../controllers/placeRequestController');
const { getSummary: getAnalyticsSummary } = require('../controllers/analyticsController');

// Yetki zinciri ROUTE seviyesinde (S22-1). Sıra: ADMIN_WEB_ONLY (Bearer, Faz 4'te açılır) →
// kimlik (Bearer ya da çerez) → rol → çerezliyse 2FA doğrulanmış olmalı (#547).
const adminOnly = [adminWebOnlyGuard(), authenticate, requireAdmin, requireAdminMfa];
// Yalnızca çerez oturumu (web): 2FA kurulum/doğrulama adımları — 2FA kapısından ÖNCE çalışır.
const adminWebSession = [requireWebSession, requireAdmin];
// Oturum içi hesap güvenliği (2FA doğrulanmış web oturumu).
const adminWebVerified = [requireWebSession, requireAdmin, requireAdminMfa];

// `POST /seed` KALDIRILDI (Faz 2 kararı, #549) → 404. Yerine: `npm run admin:create`.

// Mobil admin girişi (Bearer JWT döner). ADMIN_WEB_ONLY açıkken kapalı.
router.post('/login', adminWebOnlyGuard({ always: true }), adminLogin);

// ─── Admin web girişi + 2FA (#548) ─────────────────────────────────────────────
// `/api/admin/login` öneki → app.js `adminLoginLimiter` (IP başına 10 / 15 dk) burada da geçerli.
router.post('/login/web', requireWebOrigin, validate(loginEmailSchema), web.adminWebLogin);
router.post('/login/web/mfa', ...adminWebSession, validate(adminMfaVerifySchema), web.adminWebMfa);
// enroll/* ilk kayıt ve OTURUM İÇİ YENİDEN KURULUM için ortaktır: 2FA etkin + bu oturumda
// doğrulanmışsa yeniden kurulum (start `{ password }` ister); etkin ama doğrulanmamışsa 409.
router.post('/login/web/mfa/enroll/start', ...adminWebSession, validate(adminEnrollStartSchema), web.enrollStart);
router.post('/login/web/mfa/enroll/confirm', ...adminWebSession, validate(adminEmailCodeSchema), web.enrollConfirm);
router.post('/login/web/mfa/enroll/activate', ...adminWebSession, validate(adminTotpSchema), web.enrollActivate);

// Hesap güvenliği (oturum içi, 2FA doğrulanmış).
router.post('/login/web/mfa/recovery-codes', ...adminWebVerified, validate(adminTotpSchema), web.regenerateRecoveryCodes);
router.get('/mfa', ...adminWebVerified, web.getMfaSummary);

// ─── Admin işlemleri ───────────────────────────────────────────────────────────
router.get('/stats', ...adminOnly, getPlatformStats);
router.get('/metrics', ...adminOnly, getMetrics);
// Menü rozetleri — panel yoklar, oturumu uzatmaz (middleware/webSession NO_TOUCH_REQUESTS).
router.get('/badge-counts', ...adminOnly, getBadgeCounts);

// Ürün analitiği huni özeti — bkz. services/analyticsService.js
router.get('/analytics/summary', ...adminOnly, getAnalyticsSummary);

// Restaurant approval
router.get('/restaurants', ...adminOnly, getPendingRestaurants);
router.get('/restaurants/:id', ...adminOnly, getRestaurantDetail);
router.get('/restaurants/:id/certificate', ...adminOnly, getTaxCertificate);
router.get('/restaurants/:id/certificate/file', ...adminOnly, getTaxCertificateFile); // #550
router.post('/restaurants/:id/approve', ...adminOnly, approveRestaurant);
router.post('/restaurants/:id/reject', ...adminOnly, rejectRestaurant);

// User management
router.get('/users', ...adminOnly, getUsers);
router.post('/users/:id/suspend', ...adminOnly, suspendUser);
router.post('/users/:id/unsuspend', ...adminOnly, unsuspendUser);

// Review moderation
router.get('/reviews', ...adminOnly, getFlaggedReviews);
router.delete('/reviews/:id', ...adminOnly, deleteReview);

// User reports
router.get('/reports', ...adminOnly, getReports);
router.put('/reports/:id', ...adminOnly, handleReport);

// Manuel job tetikleme
router.post('/jobs/friend-suggestions/run', ...adminOnly, triggerFriendSuggestions);
router.post('/jobs/notification-cleanup/run', ...adminOnly, triggerNotificationCleanup);
router.post('/jobs/season-reset/run', ...adminOnly, triggerSeasonReset);

router.get('/place-requests', ...adminOnly, listRequests);
router.patch('/place-requests/:id/review', ...adminOnly, reviewRequest);

// Abonelik listesi (ADR §3 iskeleti; Faz 3'te iyzico alanlarıyla dolar).
router.get('/subscriptions', ...adminOnly, listSubscriptions);

module.exports = router;
