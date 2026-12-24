'use strict';

/**
 * PR #534 düzeltme turu: #537 (Google bağlama → web oturum iptali), restoran e-posta
 * doğrulaması (EMAIL_NOT_VERIFIED kapısı), authLimiter kapsamı, hesap bazlı başarısız giriş
 * sayacı, rapor önbelleği + aiRateLimit, CORS 403, web kaydında JWT yok, #530 abonelik
 * geçişi, iptal dönüş değeri.
 */

process.env.PUBLIC_WEB_ORIGIN = 'https://panel.test';

const request = require('supertest');
const { createTestToken } = require('../helpers');
const { seedUser, extractSid, nextIp, VALID_PW } = require('../webTestUtils');

jest.mock('../../src/utils/prisma', () => require('../webTestUtils').createFakePrisma());
jest.mock('../../src/services/googleAuth', () => ({
  verifyGoogleIdToken: jest.fn(),
  GOOGLE_WEB_CLIENT_ID: 'test-web-client-id',
}));
jest.mock('../../src/services/firebase', () => ({
  getAuth: () => ({ getUserByEmail: jest.fn().mockRejectedValue({ code: 'auth/user-not-found' }), deleteUser: jest.fn() }),
  getMessaging: () => ({ send: jest.fn() }),
}));
jest.mock('../../src/services/logService', () => ({
  logRequest: jest.fn().mockResolvedValue(undefined),
  logActivity: jest.fn().mockResolvedValue(undefined),
  ACTIVITY_TYPES: {},
}));
jest.mock('../../src/services/emailService', () => ({
  sendVerificationEmail: jest.fn().mockResolvedValue(undefined),
  sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
  sendWelcomeEmail: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/services/businessReport', () => ({ generateWeeklyReport: jest.fn() }));
jest.mock('../../src/services/sentry', () => ({
  captureException: jest.fn(),
  captureSecurityEvent: jest.fn(),
  initSentry: jest.fn(),
}));
// Bellek içi Redis: başarısız giriş sayacı ve rapor önbelleği gerçekten saklanmalı.
jest.mock('../../src/services/redis', () => {
  const store = new Map();
  const incr = jest.fn().mockResolvedValue(1);
  return {
    __store: store,
    __incr: incr,
    getRedis: () => ({
      incr, pexpire: jest.fn(), get: jest.fn(), set: jest.fn(), del: jest.fn(),
      ping: jest.fn().mockResolvedValue('PONG'),
    }),
    cacheGet: jest.fn(async (k) => (store.has(k) ? store.get(k) : null)),
    cacheSet: jest.fn(async (k, v) => { store.set(k, v); }),
    cacheDel: jest.fn(async (k) => { store.delete(k); }),
  };
});
jest.mock('../../src/jobs/reservationReminders', () => ({ scheduleReservationReminders: jest.fn() }));
jest.mock('../../src/jobs/smartNotifications', () => ({ scheduleSmartNotifications: jest.fn() }));
jest.mock('../../src/jobs/feedbackAggregator', () => ({ scheduleFeedbackAggregation: jest.fn() }));
jest.mock('../../src/jobs/friendSuggestions', () => ({ scheduleFriendSuggestions: jest.fn(), runFriendSuggestionsJob: jest.fn() }));

const prisma = require('../../src/utils/prisma');
const redis = require('../../src/services/redis');
const { verifyGoogleIdToken } = require('../../src/services/googleAuth');
const { sendVerificationEmail } = require('../../src/services/emailService');
const { generateWeeklyReport } = require('../../src/services/businessReport');
const { captureException } = require('../../src/services/sentry');
const { sessionKey } = require('../../src/services/webSessionService');
const { hashToken } = require('../../src/utils/tokenHash');
const app = require('../../src/app');

const ORIGIN = 'https://panel.test';
const cookieOf = (sid) => `__Host-eatlas_sid=${encodeURIComponent(sid)}`;

function webLogin(email, password = VALID_PW, ip = nextIp()) {
  return request(app).post('/api/auth/web/login')
    .set('Origin', ORIGIN).set('X-Forwarded-For', ip).send({ email, password });
}

async function openSession(email) {
  const res = await webLogin(email);
  expect(res.status).toBe(204);
  const sid = extractSid(res);
  const s = await request(app).get('/api/auth/web/session').set('Cookie', cookieOf(sid));
  return { sid, csrf: s.body.csrfToken, session: s };
}

const sessionStatus = async (sid) => (await request(app).get('/api/auth/web/session').set('Cookie', cookieOf(sid))).status;

beforeEach(() => {
  prisma.__users.clear();
  prisma.__sessions.clear();
  redis.__store.clear();
  jest.clearAllMocks();
  redis.__incr.mockResolvedValue(1);
});

// ─── 1. #537 ────────────────────────────────────────────────────────────────

describe('#537 — Google bağlama şifreyi iptal edince web oturumları da iptal', () => {
  it('web: doğrulanmamış hesap + açık oturum → Google girişi sonrası eski oturum 401, yeni 200', async () => {
    seedUser(prisma, { id: 'r1', email: 'kurban@test.com', emailVerified: false });
    const attacker = await openSession('kurban@test.com');

    verifyGoogleIdToken.mockResolvedValue({ sub: 'g-kurban', email: 'kurban@test.com', email_verified: true });
    const res = await request(app).post('/api/auth/web/google')
      .set('Origin', ORIGIN).set('X-Forwarded-For', nextIp()).send({ credential: 'gis' });
    expect(res.status).toBe(204);
    const fresh = extractSid(res);

    expect(prisma.__users.get('r1').passwordHash).toBeNull();
    expect(await sessionStatus(attacker.sid)).toBe(401);
    expect(await sessionStatus(fresh)).toBe(200);
  });

  it('mobil: POST /api/auth/login (Google) aynı kuralla web oturumlarını iptal eder', async () => {
    seedUser(prisma, { id: 'r1', email: 'kurban@test.com', emailVerified: false });
    const attacker = await openSession('kurban@test.com');

    verifyGoogleIdToken.mockResolvedValue({ sub: 'g-kurban', email: 'kurban@test.com', email_verified: true });
    const res = await request(app).post('/api/auth/login').set('X-Forwarded-For', nextIp()).send({ idToken: 'tok' });
    expect(res.status).toBe(200);
    expect(prisma.__users.get('r1').passwordHash).toBeNull();
    expect(prisma.__sessions.has(sessionKey(attacker.sid))).toBe(false);
  });

  it('D3: şifre silme + oturum iptali başarısızsa giriş başarı gibi devam etmez (503)', async () => {
    seedUser(prisma, { id: 'r1', email: 'kurban@test.com', emailVerified: false });
    await openSession('kurban@test.com');
    // Gerçek DB'de transaction geri alınır (şifre ve oturumlar yerinde kalır). Sahte Prisma
    // sorguları tembel değil, hemen çalıştırır; geri almayı taklit edemez. Burada yanıt ve
    // güvenlik olayları denetlenir.
    prisma.$transaction.mockRejectedValueOnce(new Error('db down'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    verifyGoogleIdToken.mockResolvedValue({ sub: 'g-kurban', email: 'kurban@test.com', email_verified: true });
    const res = await request(app).post('/api/auth/web/google')
      .set('Origin', ORIGIN).set('X-Forwarded-For', nextIp()).send({ credential: 'gis' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('ACCOUNT_LINK_FAILED');
    expect(res.headers['set-cookie']).toBeUndefined(); // yeni oturum açılmadı
    const events = warn.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(events).toContain('WEB_SESSION_REVOKE_FAILED');
    expect(events).not.toContain('ACCOUNT_LINK_PASSWORD_REVOKED');
    warn.mockRestore();
  });

  it('doğrulanmış hesap: Google bağlama şifreyi SİLMEZ, oturumlara dokunmaz', async () => {
    seedUser(prisma, { id: 'r1', email: 'sahip@test.com', emailVerified: true });
    const own = await openSession('sahip@test.com');
    const hashBefore = prisma.__users.get('r1').passwordHash;

    verifyGoogleIdToken.mockResolvedValue({ sub: 'g-sahip', email: 'sahip@test.com', email_verified: true });
    const res = await request(app).post('/api/auth/login').set('X-Forwarded-For', nextIp()).send({ idToken: 'tok' });
    expect(res.status).toBe(200);
    expect(prisma.__users.get('r1').passwordHash).toBe(hashBefore);
    expect(prisma.__users.get('r1').googleId).toBe('g-sahip');
    expect(await sessionStatus(own.sid)).toBe(200);
  });
});

// ─── 2. E-posta doğrulaması ─────────────────────────────────────────────────

describe('restoran e-posta doğrulaması', () => {
  const REG = {
    email: 'yeni@test.com', password: 'sifre-12345', ownerName: 'Ali', businessName: 'Lokanta',
    taxNumber: '1234567890', taxOffice: 'Kadıköy', phone: '05551112233', contactEmail: 'iletisim@test.com',
    address: 'Adres', businessCategory: 'restaurant',
  };

  it('kayıt doğrulama e-postası gönderir (rol RESTAURANT), DB\'de token HMAC\'li', async () => {
    const res = await request(app).post('/api/restaurant-account/register')
      .set('X-Forwarded-For', nextIp()).send(REG);
    expect(res.status).toBe(201);
    expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
    const [to, , rawToken, opts] = sendVerificationEmail.mock.calls[0];
    expect(to).toBe('yeni@test.com');
    expect(opts).toEqual({ role: 'RESTAURANT' });
    const created = prisma.user.create.mock.calls[0][0].data;
    expect(created.emailVerificationToken).toBe(hashToken(rawToken));
    expect(created.emailVerificationToken).not.toBe(rawToken);
    expect(created.emailVerificationExpiry.getTime()).toBeGreaterThan(Date.now());
  });

  it('mobil kayıt (Origin yok) → yanıtta JWT var (sözleşme aynı)', async () => {
    const res = await request(app).post('/api/restaurant-account/register')
      .set('X-Forwarded-For', nextIp()).send(REG);
    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user.role).toBe('RESTAURANT');
  });

  it('web kaydı (Origin var) → yanıtta JWT YOK', async () => {
    const res = await request(app).post('/api/restaurant-account/register')
      .set('Origin', ORIGIN).set('X-Forwarded-For', nextIp()).send(REG);
    expect(res.status).toBe(201);
    expect(res.body.token).toBeUndefined();
    expect(res.body.user.email).toBe('yeni@test.com');
  });

  it('doğrulanmamış restoran çerezle → 403 EMAIL_NOT_VERIFIED; muaf uçlar çalışır', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com', emailVerified: false });
    prisma.restaurantProfile.findUnique.mockResolvedValue({ id: 'rp1', userId: 'r1' });
    const { sid, csrf, session } = await openSession('r1@test.com');

    expect(session.status).toBe(200);
    expect(session.body.user.emailVerified).toBe(false);

    const me = await request(app).get('/api/restaurant-account/me').set('Cookie', cookieOf(sid));
    expect(me.status).toBe(403);
    expect(me.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(typeof me.body.error).toBe('string');

    const authMe = await request(app).get('/api/auth/me').set('Cookie', cookieOf(sid));
    expect(authMe.body.code).toBe('EMAIL_NOT_VERIFIED');

    // resend-verification: çerez + CSRF ile çalışır, CSRF'siz reddedilir.
    const noCsrf = await request(app).post('/api/auth/resend-verification')
      .set('Cookie', cookieOf(sid)).set('Origin', ORIGIN);
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.code).toBe('CSRF_INVALID');
    const resend = await request(app).post('/api/auth/resend-verification')
      .set('Cookie', cookieOf(sid)).set('Origin', ORIGIN).set('X-CSRF-Token', csrf);
    expect(resend.status).toBe(200);
    expect(sendVerificationEmail).toHaveBeenCalledWith('r1@test.com', expect.any(String), expect.any(String), { role: 'RESTAURANT' });

    const out = await request(app).post('/api/auth/web/logout-all')
      .set('Cookie', cookieOf(sid)).set('Origin', ORIGIN).set('X-CSRF-Token', csrf);
    expect(out.status).toBe(204);
  });

  it('logout doğrulanmamış hesapta da çalışır', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com', emailVerified: false });
    const { sid, csrf } = await openSession('r1@test.com');
    const out = await request(app).post('/api/auth/web/logout')
      .set('Cookie', cookieOf(sid)).set('Origin', ORIGIN).set('X-CSRF-Token', csrf);
    expect(out.status).toBe(204);
    expect(await sessionStatus(sid)).toBe(401);
  });

  it('verify-email sonrası aynı çerezle panel uçları açılır', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com', emailVerified: false });
    prisma.restaurantProfile.findUnique.mockResolvedValue({ id: 'rp1', userId: 'r1' });
    const { sid } = await openSession('r1@test.com');
    // Sahte findFirst `gt` bilmez → token eşleşmesini açıkça döndür.
    prisma.user.findFirst.mockResolvedValueOnce({ ...prisma.__users.get('r1') });

    const v = await request(app).post('/api/auth/verify-email')
      .set('Origin', ORIGIN).set('X-Forwarded-For', nextIp()).send({ token: 'ham-token' });
    expect(v.status).toBe(200);

    const me = await request(app).get('/api/restaurant-account/me').set('Cookie', cookieOf(sid));
    expect(me.status).toBe(200);
  });

  it('mobil Bearer yolu ETKİLENMEZ: doğrulanmamış restoran Bearer ile 200', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com', emailVerified: false });
    prisma.restaurantProfile.findUnique.mockResolvedValue({ id: 'rp1', userId: 'r1' });
    const res = await request(app).get('/api/restaurant-account/me')
      .set('Authorization', `Bearer ${createTestToken('r1')}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('rp1');
  });
});

// ─── 3. authLimiter kapsamı ─────────────────────────────────────────────────

describe('authLimiter yalnızca kimlik bilgisi alan POST uçlarında', () => {
  it('geçerli çerezle aynı IP\'den 25× GET /web/session → hiç 429 yok', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    const { sid } = await openSession('r1@test.com');
    const ip = nextIp();
    for (let i = 0; i < 25; i += 1) {
      const r = await request(app).get('/api/auth/web/session').set('Cookie', cookieOf(sid)).set('X-Forwarded-For', ip);
      expect(r.status).toBe(200);
    }
  });

  it('aynı IP\'den 25× GET /api/auth/me (Bearer) → 429 yok', async () => {
    seedUser(prisma, { id: 'u1', email: 'u1@test.com', role: 'USER' });
    const ip = nextIp();
    for (let i = 0; i < 25; i += 1) {
      const r = await request(app).get('/api/auth/me')
        .set('Authorization', `Bearer ${createTestToken('u1')}`).set('X-Forwarded-For', ip);
      expect(r.status).toBe(200);
    }
  });

  it('restaurant-account/register artık authLimiter altında (21. istek 429)', async () => {
    const ip = nextIp();
    for (let i = 0; i < 20; i += 1) {
      const r = await request(app).post('/api/restaurant-account/register').set('X-Forwarded-For', ip).send({});
      expect(r.status).toBe(400);
    }
    const blocked = await request(app).post('/api/restaurant-account/register').set('X-Forwarded-For', ip).send({});
    expect(blocked.status).toBe(429);
  });
});

// ─── 4. Hesap bazlı başarısız deneme sayacı ─────────────────────────────────

describe('hesap bazlı başarısız giriş sayacı (web + mobil ortak)', () => {
  it('10 yanlış denemeden sonra doğru şifre de 429 ACCOUNT_LOCKED (farklı IP\'lerden)', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    for (let i = 0; i < 10; i += 1) {
      expect((await webLogin('r1@test.com', 'yanlis')).status).toBe(401);
    }
    const locked = await webLogin('r1@test.com');
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('ACCOUNT_LOCKED');
    expect(prisma.__sessions.size).toBe(0);

    // Aynı sayaç mobil girişi de kilitler.
    const mobile = await request(app).post('/api/auth/login/email').set('X-Forwarded-For', nextIp())
      .send({ email: 'r1@test.com', password: VALID_PW });
    expect(mobile.status).toBe(429);
    expect(mobile.body.code).toBe('ACCOUNT_LOCKED');
  });

  it('mobil yanlış denemeler web girişini de kilitler', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    for (let i = 0; i < 10; i += 1) {
      const r = await request(app).post('/api/auth/login/email').set('X-Forwarded-For', nextIp())
        .send({ email: 'r1@test.com', password: 'yanlis' });
      expect(r.status).toBe(401);
    }
    expect((await webLogin('r1@test.com')).status).toBe(429);
  });

  it('başarılı giriş sayacı sıfırlar', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    for (let i = 0; i < 9; i += 1) await webLogin('r1@test.com', 'yanlis');
    expect((await webLogin('r1@test.com')).status).toBe(204);
    expect(redis.__store.has('login-fail:r1@test.com')).toBe(false);
    expect((await webLogin('r1@test.com', 'yanlis')).status).toBe(401);
  });

  it('kilit, olmayan hesap için de aynı yanıtı verir (varlık sızmaz)', async () => {
    for (let i = 0; i < 10; i += 1) await webLogin('yok@test.com', 'x');
    const res = await webLogin('yok@test.com', 'x');
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('ACCOUNT_LOCKED');
  });
});

// ─── 5. Rapor önbelleği + aiRateLimit ───────────────────────────────────────

describe('GET /restaurant-account/report', () => {
  beforeEach(() => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    prisma.subscription.findUnique.mockResolvedValue({ status: 'active', expiresAt: new Date(Date.now() + 86400000) });
    prisma.restaurantProfile.findUnique.mockResolvedValue({ id: 'rp1', placeId: null });
    prisma.reservation.findMany.mockResolvedValue([]);
    generateWeeklyReport.mockResolvedValue({ report: 'Bu hafta iyi geçti.', model: 'claude-haiku-4-5', fallback: false });
  });

  const get = () => request(app).get('/api/restaurant-account/report').set('Authorization', `Bearer ${createTestToken('r1')}`);

  it('aynı gün ikinci istek önbellekten — Claude bir kez çağrılır', async () => {
    const a = await get();
    const b = await get();
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body.report).toBe('Bu hafta iyi geçti.');
    expect(b.body.generatedAt).toBe(a.body.generatedAt);
    expect(generateWeeklyReport).toHaveBeenCalledTimes(1);
  });

  it('yedek şablon (fallback) önbelleğe alınmaz', async () => {
    generateWeeklyReport.mockResolvedValue({ report: 'şablon', model: null, fallback: true });
    await get();
    await get();
    expect(generateWeeklyReport).toHaveBeenCalledTimes(2);
  });

  it('aiRateLimit aşımında 429, Claude çağrılmaz', async () => {
    redis.__incr.mockResolvedValue(999);
    const res = await get();
    expect(res.status).toBe(429);
    expect(generateWeeklyReport).not.toHaveBeenCalled();
  });
});

// ─── 6. CORS 403 ─────────────────────────────────────────────────────────────

describe('CORS reddi', () => {
  it('listede olmayan origin → 403, Sentry\'ye gitmez, istek işlenmez', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    const { sid, csrf } = await openSession('r1@test.com');
    const res = await request(app).put('/api/restaurant-account/hours')
      .set('Cookie', cookieOf(sid)).set('Origin', 'https://kotu.example').set('X-CSRF-Token', csrf)
      .send({ openingHours: {} });
    expect(res.status).toBe(403);
    expect(captureException).not.toHaveBeenCalled();
    expect(prisma.restaurantProfile.update).not.toHaveBeenCalled();
  });
});

// ─── 8. #530 ─────────────────────────────────────────────────────────────────

describe('#530 — acceptsReservations yalnızca false→true geçişinde abonelik ister', () => {
  beforeEach(() => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    prisma.subscription.findUnique.mockResolvedValue({ status: 'expired', expiresAt: new Date(Date.now() - 1000) });
    prisma.restaurantProfile.update.mockImplementation(async ({ data }) => ({ id: 'rp1', ...data }));
  });

  const put = (body) => request(app).put('/api/restaurant-account/info')
    .set('Authorization', `Bearer ${createTestToken('r1')}`).send(body);

  it('zaten açıkken true + koltuk kapasitesi → abonesiz 200', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValue({ id: 'rp1', acceptsReservations: true });
    const res = await put({ acceptsReservations: true, seatCapacity: 30 });
    expect(res.status).toBe(200);
    expect(res.body.seatCapacity).toBe(30);
  });

  it('kapalıyken true → abonesiz 403 SUBSCRIPTION_REQUIRED, metin "aktif abonelik"', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValue({ id: 'rp1', acceptsReservations: false });
    const res = await put({ acceptsReservations: true, seatCapacity: 30 });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SUBSCRIPTION_REQUIRED');
    expect(res.body.error).toMatch(/aktif abonelik/);
    expect(res.body.error).not.toMatch(/Premium/);
    expect(prisma.restaurantProfile.update).not.toHaveBeenCalled();
  });
});

// ─── 9. İptal dönüş değeri ──────────────────────────────────────────────────

describe('şifre sıfırlamada oturum iptalinin sonucu yanıtta', () => {
  function primeReset() {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    prisma.user.findFirst.mockResolvedValueOnce({ ...prisma.__users.get('r1') });
  }
  const reset = () => request(app).post('/api/auth/reset-password').set('X-Forwarded-For', nextIp())
    .send({ token: 't', password: 'yeni-sifre-123' });

  it('iptal başarılı → webSessionsRevoked: true', async () => {
    primeReset();
    const res = await reset();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'Şifre başarıyla güncellendi', webSessionsRevoked: true });
  });

  it('iptal başarısız → webSessionsRevoked: false (istemci "kapatıldı" demez)', async () => {
    primeReset();
    prisma.webSession.deleteMany.mockRejectedValueOnce(new Error('db down'));
    const res = await reset();
    expect(res.status).toBe(200);
    expect(res.body.webSessionsRevoked).toBe(false);
  });
});

// ─── Yoklama ucu oturumu uzatmaz ────────────────────────────────────────────

describe('GET /api/notifications/unread-count oturumun boşta kalma süresini uzatmaz', () => {
  let nowSpy;
  afterEach(() => nowSpy && nowSpy.mockRestore());

  it('yalnızca yoklama yapan sekme 72 saat sonra düşer', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    prisma.notification.count.mockResolvedValue(0);
    const t0 = Date.now();
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(t0);
    const sid = extractSid(await webLogin('r1@test.com'));
    prisma.webSession.update.mockClear();

    const poll = () => request(app).get('/api/notifications/unread-count').set('Cookie', cookieOf(sid));

    nowSpy.mockReturnValue(t0 + 10 * 60 * 1000);
    expect((await poll()).status).toBe(200);
    expect(prisma.webSession.update).not.toHaveBeenCalled();

    nowSpy.mockReturnValue(t0 + 71 * 60 * 60 * 1000);
    expect((await poll()).status).toBe(200);
    expect(prisma.webSession.update).not.toHaveBeenCalled();

    nowSpy.mockReturnValue(t0 + 72 * 60 * 60 * 1000 + 1);
    expect((await poll()).status).toBe(401);
  });

  it('aynı oturumla gerçek bir istek lastSeenAt\'i yeniler', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com' });
    const t0 = Date.now();
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(t0);
    const sid = extractSid(await webLogin('r1@test.com'));
    prisma.webSession.update.mockClear();
    nowSpy.mockReturnValue(t0 + 10 * 60 * 1000);
    await request(app).get('/api/auth/web/session').set('Cookie', cookieOf(sid));
    expect(prisma.webSession.update).toHaveBeenCalledTimes(1);
  });
});
