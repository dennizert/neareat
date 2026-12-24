'use strict';

/**
 * Admin web paneli — Faz 2 (#547 oturum + 2FA kapısı + ADMIN_WEB_ONLY, #548 giriş/2FA uçları).
 *
 * Sahte Prisma oturum ve 2FA satırlarını gerçekten sakladığı için (tests/webTestUtils.js)
 * giriş → e-posta kodu → QR → ilk TOTP → kurtarma kodları → admin uçları zinciri uçtan uca
 * bağlanır. TOTP kodları test içinde, yanıttaki otpauth URI'sinden alınan sırla üretilir.
 * Zaman `Date.now` üzerinden ilerletilir (oturum boşta kalma + TOTP adımları).
 */

const crypto = require('crypto');

process.env.PUBLIC_WEB_ORIGIN = 'https://panel.test';
process.env.MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');

const request = require('supertest');
const { createTestToken } = require('../helpers');
const { seedUser, extractSid, nextIp, VALID_PW } = require('../webTestUtils');

jest.mock('../../src/utils/prisma', () => require('../webTestUtils').createFakePrisma());
jest.mock('../../src/services/firebase', () => ({
  getAuth: () => ({ getUserByEmail: jest.fn(), deleteUser: jest.fn() }),
  getMessaging: () => ({ send: jest.fn() }),
}));
jest.mock('../../src/services/logService', () => ({
  logRequest: jest.fn().mockResolvedValue(undefined),
  logActivity: jest.fn().mockResolvedValue(undefined),
  ACTIVITY_TYPES: {},
}));
jest.mock('../../src/services/redis', () => ({
  getRedis: () => ({ get: jest.fn(), set: jest.fn(), del: jest.fn(), ping: jest.fn().mockResolvedValue('PONG') }),
  cacheGet: jest.fn().mockResolvedValue(null),
  cacheSet: jest.fn().mockResolvedValue(undefined),
  cacheDel: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/services/emailService', () => ({
  ...jest.requireActual('../../src/services/emailService'),
  sendAdminMfaCodeEmail: jest.fn().mockResolvedValue(undefined),
  sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/jobs/reservationReminders', () => ({ scheduleReservationReminders: jest.fn() }));
jest.mock('../../src/jobs/smartNotifications', () => ({ scheduleSmartNotifications: jest.fn() }));
jest.mock('../../src/jobs/feedbackAggregator', () => ({ scheduleFeedbackAggregation: jest.fn() }));
jest.mock('../../src/jobs/friendSuggestions', () => ({ scheduleFriendSuggestions: jest.fn(), runFriendSuggestionsJob: jest.fn() }));

const prisma = require('../../src/utils/prisma');
const emailService = require('../../src/services/emailService');
const { __resetMemoryMfaFails } = require('../../src/services/loginAttempts');
const { __resetMemoryEmailSends } = require('../../src/services/emailThrottle');
const { sessionKey } = require('../../src/services/webSessionService');
const totp = require('../../src/utils/totp');
const app = require('../../src/app');

const ORIGIN = 'https://panel.test';
const MIN = 60 * 1000;

// ─── Saat ───────────────────────────────────────────────────────────────────
let clock;
beforeEach(() => {
  // Gerçek saatten başlar: bazı mevcut kodlar `new Date()` (argümansız) kullanıyor.
  clock = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => { jest.restoreAllMocks(); delete process.env.ADMIN_WEB_ONLY; });
const advance = (ms) => { clock += ms; };

// ─── Veri ───────────────────────────────────────────────────────────────────
beforeEach(() => {
  prisma.__users.clear();
  prisma.__sessions.clear();
  prisma.__mfas.clear();
  __resetMemoryMfaFails();
  __resetMemoryEmailSends();
  emailService.sendAdminMfaCodeEmail.mockReset().mockResolvedValue(undefined);
  seedUser(prisma, { id: 'adm', email: 'admin@test.com', role: 'ADMIN', displayName: 'Yönetici' });
  seedUser(prisma, { id: 'adm2', email: 'admin2@test.com', role: 'ADMIN' });
  seedUser(prisma, { id: 'r1', email: 'r1@test.com', role: 'RESTAURANT' });
  seedUser(prisma, { id: 'u1', email: 'u1@test.com', role: 'USER' });
});

// ─── İstek yardımcıları ─────────────────────────────────────────────────────
const cookieOf = (sid) => `__Host-eatlas_sid=${encodeURIComponent(sid)}`;

function adminLogin(email = 'admin@test.com', password = VALID_PW) {
  return request(app).post('/api/admin/login/web').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
    .send({ email, password });
}

function get(path, sid) {
  return request(app).get(path).set('Cookie', cookieOf(sid)).set('X-Forwarded-For', nextIp());
}

async function sessionOf(sid) {
  const res = await get('/api/auth/web/session', sid);
  return res;
}

async function post(path, sid, body = {}) {
  const s = await sessionOf(sid);
  return request(app).post(path).set('Cookie', cookieOf(sid)).set('X-Forwarded-For', nextIp())
    .set('Origin', ORIGIN).set('X-CSRF-Token', s.body.csrfToken).send(body);
}

async function loginSid(email) {
  const res = await adminLogin(email);
  expect(res.status).toBe(204);
  return extractSid(res);
}

function lastEmailCode() {
  const calls = emailService.sendAdminMfaCodeEmail.mock.calls;
  return calls[calls.length - 1][2];
}

/** Tam kayıt → { sid (2FA'lı, yenilenmiş), secret, recoveryCodes }. */
async function enroll(email = 'admin@test.com') {
  const sid0 = await loginSid(email);
  expect((await post('/api/admin/login/web/mfa/enroll/start', sid0)).status).toBe(200);
  const confirm = await post('/api/admin/login/web/mfa/enroll/confirm', sid0, { emailCode: lastEmailCode() });
  expect(confirm.status).toBe(200);
  const secret = totp.base32Decode(new URL(confirm.body.otpauthUri).searchParams.get('secret'));
  const act = await post('/api/admin/login/web/mfa/enroll/activate', sid0, { code: totp.totpAt(secret, clock) });
  expect(act.status).toBe(200);
  return { sid: extractSid(act), oldSid: sid0, secret, recoveryCodes: act.body.recoveryCodes };
}

/** Kayıtlı admin için şifre + TOTP → 2FA'lı oturum. Tekrar korumasına takılmamak için saat ilerler. */
async function fullLogin(secret, email = 'admin@test.com') {
  advance(31 * 1000);
  const sid0 = await loginSid(email);
  const res = await post('/api/admin/login/web/mfa', sid0, { code: totp.totpAt(secret, clock) });
  expect(res.status).toBe(204);
  return extractSid(res);
}

// ════════════════════════════════════════════════════════════════════════════
describe('POST /api/admin/login/web — şifre adımı', () => {
  it('doğru şifreyle ADMIN → 204 + __Host- çerezi; oturum 2FA\'sız açılır', async () => {
    const res = await adminLogin();
    expect(res.status).toBe(204);
    expect(res.headers['set-cookie'][0]).toMatch(/^__Host-eatlas_sid=.+; Path=\/; .*HttpOnly/);
    const row = prisma.__sessions.get(sessionKey(extractSid(res)));
    expect(row.role).toBe('ADMIN');
    expect(row.mfaVerifiedAt).toBeNull();
  });

  it('RESTAURANT, USER ve yanlış şifre AYNI statü ve gövdeyi alır', async () => {
    const wrong = await adminLogin('admin@test.com', 'yanlis-sifre-123');
    const rest = await adminLogin('r1@test.com');
    const user = await adminLogin('u1@test.com');
    const none = await adminLogin('yok@test.com');
    for (const r of [rest, user, none]) {
      expect(r.status).toBe(wrong.status);
      expect(r.body).toEqual(wrong.body);
    }
    expect(wrong.status).toBe(401);
    expect(prisma.__sessions.size).toBe(0);
  });

  it('askıdaki admin mevcut askı mesajını alır', async () => {
    prisma.__users.get('adm').isSuspended = true;
    const res = await adminLogin();
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Hesabınız askıya alınmıştır.' });
  });

  it('Origin panel değilse 403 ORIGIN_INVALID', async () => {
    // Origin başlığı yok (bilinmeyen origin'i CORS zaten daha önce reddeder).
    const res = await request(app).post('/api/admin/login/web')
      .set('X-Forwarded-For', nextIp()).send({ email: 'admin@test.com', password: VALID_PW });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ORIGIN_INVALID');
    const foreign = await request(app).post('/api/admin/login/web').set('Origin', 'https://kotu.site')
      .set('X-Forwarded-For', nextIp()).send({ email: 'admin@test.com', password: VALID_PW });
    expect(foreign.status).toBe(403);
    expect(prisma.__sessions.size).toBe(0);
  });

  it('restoran giriş ucu ADMIN\'i yanlış şifreyle aynı genel mesajla reddeder', async () => {
    const asAdmin = await request(app).post('/api/auth/web/login').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
      .send({ email: 'admin@test.com', password: VALID_PW });
    const wrong = await request(app).post('/api/auth/web/login').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
      .send({ email: 'r1@test.com', password: 'yanlis-sifre-123' });
    expect(asAdmin.status).toBe(401);
    expect(asAdmin.body).toEqual(wrong.body);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('GET /api/auth/web/session — mfa alanı', () => {
  it('kayıt yok → enroll; etkin ama doğrulanmamış → required; doğrulanmış → none', async () => {
    const sid0 = await loginSid();
    expect((await sessionOf(sid0)).body.mfa).toBe('enroll');
    const { sid, secret } = await enroll();
    expect((await sessionOf(sid)).body.mfa).toBe('none');
    advance(31 * 1000);
    const sid2 = await loginSid();
    expect((await sessionOf(sid2)).body.mfa).toBe('required');
    const ok = await post('/api/admin/login/web/mfa', sid2, { code: totp.totpAt(secret, clock) });
    expect((await sessionOf(extractSid(ok))).body.mfa).toBe('none');
  });

  it('admin oturum yanıtı boşta/mutlak bitişi içerir (8 sa)', async () => {
    const sid0 = await loginSid();
    const s = await sessionOf(sid0);
    expect(new Date(s.body.absoluteExpiresAt).getTime() - clock).toBe(8 * 60 * MIN);
    expect(new Date(s.body.idleExpiresAt).getTime() - clock).toBe(30 * MIN);
  });

  it('doğrulanmış oturumda şifresiz enroll/start → 400 PASSWORD_REQUIRED, hata sayacı ARTMAZ', async () => {
    const { cacheSet } = require('../../src/services/redis');
    const { sid } = await enroll();
    cacheSet.mockClear();
    for (let i = 0; i < 12; i += 1) {
      const res = await post('/api/admin/login/web/mfa/enroll/start', sid, {});
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('PASSWORD_REQUIRED');
    }
    // Şifre sayacı (login-fail:*) hiç yazılmadı → hesap kilitlenmez.
    expect(cacheSet.mock.calls.some(([k]) => String(k).startsWith('login-fail:'))).toBe(false);
    expect(emailService.sendAdminMfaCodeEmail).toHaveBeenCalledTimes(1); // yalnızca ilk kayıttaki
  });

  it('restoran oturumunda yanıt değişmez (mfa: none)', async () => {
    const res = await request(app).post('/api/auth/web/login').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
      .send({ email: 'r1@test.com', password: VALID_PW });
    const s = await sessionOf(extractSid(res));
    expect(s.status).toBe(200);
    expect(s.body.mfa).toBe('none');
    expect(Object.keys(s.body).sort()).toEqual(['csrfToken', 'mfa', 'user']);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('2FA kapısı (#547)', () => {
  const GATED = ['/api/admin/stats', '/api/logs', '/webhooks/google-play/last', '/api/admin/subscriptions'];

  it.each(GATED)('2FA\'sız çerezli admin %s → 403 MFA_REQUIRED', async (path) => {
    const sid = await loginSid();
    const res = await get(path, sid);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MFA_REQUIRED');
  });

  it('2FA doğrulanmışken aynı uçlar 200', async () => {
    const { sid } = await enroll();
    for (const path of GATED) {
      const res = await get(path, sid);
      expect([path, res.status]).toEqual([path, 200]);
    }
  });

  it('restoran çerezi /api/admin/* → 403 mevcut mesaj', async () => {
    const res = await request(app).post('/api/auth/web/login').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
      .send({ email: 'r1@test.com', password: VALID_PW });
    const out = await get('/api/admin/stats', extractSid(res));
    expect(out.status).toBe(403);
    expect(out.body).toEqual({ error: 'Admin yetkisi gerekli' });
  });

  it('rolü sonradan değişen hesabın oturumu geçersiz (401)', async () => {
    const res = await request(app).post('/api/auth/web/login').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
      .send({ email: 'r1@test.com', password: VALID_PW });
    const sid = extractSid(res);
    prisma.__users.get('r1').role = 'ADMIN';
    const out = await get('/api/auth/web/session', sid);
    expect(out.status).toBe(401);
    expect(out.body.code).toBe('WEB_SESSION_INVALID');
  });

  it('Bearer (mobil) admin ADMIN_WEB_ONLY kapalıyken 2FA\'sız çalışır', async () => {
    const res = await request(app).get('/api/admin/stats').set('Authorization', `Bearer ${createTestToken('adm')}`);
    expect(res.status).toBe(200);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('ADMIN_WEB_ONLY bayrağı', () => {
  const bearer = () => `Bearer ${createTestToken('adm')}`;

  it.each(['/api/admin/stats', '/api/logs', '/webhooks/google-play/last'])('açıkken Bearer %s → 403 ADMIN_WEB_ONLY + olay', async (path) => {
    process.env.ADMIN_WEB_ONLY = 'true';
    const spy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await request(app).get(path).set('Authorization', bearer());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_WEB_ONLY');
    expect(spy.mock.calls.some((c) => String(c[1]).includes('"ADMIN_BEARER_REJECTED"'))).toBe(true);
  });

  it('açıkken mobil /api/admin/login de 403', async () => {
    process.env.ADMIN_WEB_ONLY = 'true';
    const res = await request(app).post('/api/admin/login').set('X-Forwarded-For', nextIp())
      .send({ email: 'admin@test.com', password: VALID_PW });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_WEB_ONLY');
  });

  it('açıkken çerezli 2FA\'lı admin etkilenmez', async () => {
    const { sid } = await enroll();
    process.env.ADMIN_WEB_ONLY = 'true';
    expect((await get('/api/admin/stats', sid)).status).toBe(200);
  });

  it('kapalıyken mobil /api/admin/login bugünkü gibi token döner', async () => {
    const res = await request(app).post('/api/admin/login').set('X-Forwarded-For', nextIp())
      .send({ email: 'admin@test.com', password: VALID_PW });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('admin oturum süreleri (30 dk boşta / 8 sa mutlak)', () => {
  it('29. dakikada istek geçerli; son istekten 31 dk sonra 401', async () => {
    const { sid } = await enroll();
    advance(29 * MIN);
    expect((await get('/api/admin/stats', sid)).status).toBe(200);
    advance(31 * MIN);
    const res = await get('/api/admin/stats', sid);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('WEB_SESSION_INVALID');
  });

  it('etkin kullanılsa bile 8 saat sonunda 401', async () => {
    const { sid } = await enroll();
    for (let i = 0; i < 16; i += 1) {
      advance(29 * MIN);
      expect((await get('/api/admin/stats', sid)).status).toBe(200);
    }
    advance(20 * MIN); // toplam 8 sa 4 dk
    expect((await get('/api/admin/stats', sid)).status).toBe(401);
  });

  it('yoklama uçları (unread-count, badge-counts) oturumu uzatmaz', async () => {
    const { sid } = await enroll();
    for (let i = 0; i < 4; i += 1) {
      advance(7 * MIN);
      expect((await get('/api/admin/badge-counts', sid)).status).toBe(200);
      await get('/api/notifications/unread-count', sid);
    }
    // 28 dk boyunca yalnızca yoklama; son kullanıcı isteğinden 31 dk sonra oturum düşmüş olmalı.
    advance(3 * MIN);
    expect((await get('/api/admin/stats', sid)).status).toBe(401);
  });

  it('restoran oturumu 72 sa / 14 gün kalır (admin süreleri etkilemez)', async () => {
    const res = await request(app).post('/api/auth/web/login').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
      .send({ email: 'r1@test.com', password: VALID_PW });
    const row = prisma.__sessions.get(sessionKey(extractSid(res)));
    expect(row.absoluteExpiresAt.getTime() - clock).toBe(14 * 24 * 60 * MIN);
    expect(row.idleExpiresAt.getTime() - clock).toBe(72 * 60 * MIN);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('2FA kaydı (#548)', () => {
  it('start yalnızca hesabın kayıtlı e-postasına 6 haneli kod gönderir', async () => {
    const sid = await loginSid();
    const res = await post('/api/admin/login/web/mfa/enroll/start', sid);
    expect(res.status).toBe(200);
    expect(res.body.expiresInSeconds).toBe(600);
    const [to, , code] = emailService.sendAdminMfaCodeEmail.mock.calls[0];
    expect(to).toBe('admin@test.com');
    expect(code).toMatch(/^\d{6}$/);
  });

  it('Resend hatasında 503 EMAIL_SEND_FAILED ve oturum açık kalır', async () => {
    const sid = await loginSid();
    emailService.sendAdminMfaCodeEmail.mockRejectedValueOnce(new Error('resend down'));
    const res = await post('/api/admin/login/web/mfa/enroll/start', sid);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('EMAIL_SEND_FAILED');
    expect((await sessionOf(sid)).status).toBe(200);
  });

  it('Redis yokken de hesap başına saatlik kod gönderim sınırı geçerli (4. istek 429); giriş etkilenmez', async () => {
    // Bu dosyada getRedis sahte nesnesinde MULTI yok → Redis hatası gibi bellek yedeğine düşülür.
    const sid = await loginSid();
    for (let i = 0; i < 3; i += 1) {
      expect((await post('/api/admin/login/web/mfa/enroll/start', sid)).status).toBe(200);
    }
    const res = await post('/api/admin/login/web/mfa/enroll/start', sid);
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('EMAIL_THROTTLED');
    expect(emailService.sendAdminMfaCodeEmail).toHaveBeenCalledTimes(3);
    // Yeni oturumla da aşılamaz (sayaç hesap/adres başına); şifre adımı ise 429 almaz.
    const sid2 = await loginSid();
    expect((await post('/api/admin/login/web/mfa/enroll/start', sid2)).status).toBe(429);
  });

  it('oturumlu uçlar CSRF ister', async () => {
    const sid = await loginSid();
    const res = await request(app).post('/api/admin/login/web/mfa/enroll/start').set('Cookie', cookieOf(sid))
      .set('Origin', ORIGIN).set('X-Forwarded-For', nextIp());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_INVALID');
  });

  it('confirm URI\'yi bir kez verir (issuer Eatlas, hesap = e-posta); yanlış kod 400', async () => {
    const sid = await loginSid();
    await post('/api/admin/login/web/mfa/enroll/start', sid);
    const code = lastEmailCode();
    const bad = await post('/api/admin/login/web/mfa/enroll/confirm', sid, { emailCode: code === '000000' ? '111111' : '000000' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('EMAIL_CODE_INVALID');
    const ok = await post('/api/admin/login/web/mfa/enroll/confirm', sid, { emailCode: code });
    expect(ok.status).toBe(200);
    expect(ok.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/Eatlas:admin%40test\.com\?.*issuer=Eatlas/);
    const again = await post('/api/admin/login/web/mfa/enroll/confirm', sid, { emailCode: code });
    expect(again.status).toBe(400);
    expect(again.body.otpauthUri).toBeUndefined();
  });

  it('activate: 2FA etkinleşir, kimlik yenilenir (eski çerez 401), 10 kod bir kez döner', async () => {
    const { sid, oldSid, recoveryCodes } = await enroll();
    expect(recoveryCodes).toHaveLength(10);
    expect(sid).not.toBe(oldSid);
    expect((await sessionOf(oldSid)).status).toBe(401);
    expect(prisma.__sessions.get(sessionKey(sid)).mfaVerifiedAt).toBeInstanceOf(Date);
    // Doğrulanmış oturumda enroll/* yeniden kurulum akışıdır; başlatılmamış olduğu için 400.
    const again = await post('/api/admin/login/web/mfa/enroll/activate', sid, { code: '123456' });
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('MFA_ENROLL_NOT_STARTED');
    expect(again.body.recoveryCodes).toBeUndefined();
  });

  it('etkin 2FA\'sı olan admin enroll/* çağırırsa 409, sır değişmez', async () => {
    const { secret } = await enroll();
    const before = prisma.__mfas.get('adm').secretEnc;
    advance(31 * 1000);
    const sid = await loginSid();
    for (const step of ['start', 'confirm', 'activate']) {
      const res = await post(`/api/admin/login/web/mfa/enroll/${step}`, sid, { emailCode: '123456', code: '123456' });
      expect([step, res.status]).toEqual([step, 409]);
    }
    expect(prisma.__mfas.get('adm').secretEnc).toBe(before);
    expect(secret).toBeDefined();
  });

  it('MFA_ENCRYPTION_KEY yoksa start 503 MFA_NOT_CONFIGURED, e-posta gitmez', async () => {
    const key = process.env.MFA_ENCRYPTION_KEY;
    delete process.env.MFA_ENCRYPTION_KEY;
    try {
      const sid = await loginSid();
      const res = await post('/api/admin/login/web/mfa/enroll/start', sid);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('MFA_NOT_CONFIGURED');
      expect(emailService.sendAdminMfaCodeEmail).not.toHaveBeenCalled();
    } finally {
      process.env.MFA_ENCRYPTION_KEY = key;
    }
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('POST /api/admin/login/web/mfa — 2FA adımı', () => {
  it('doğru TOTP → 204, kimlik yenilenir; aynı kod ikinci kez reddedilir', async () => {
    const { secret } = await enroll();
    advance(31 * 1000);
    const sid0 = await loginSid();
    const code = totp.totpAt(secret, clock);
    const ok = await post('/api/admin/login/web/mfa', sid0, { code });
    expect(ok.status).toBe(204);
    expect(extractSid(ok)).not.toBe(sid0);
    expect((await sessionOf(sid0)).status).toBe(401);

    const sid1 = await loginSid();
    const replay = await post('/api/admin/login/web/mfa', sid1, { code });
    expect(replay.status).toBe(400);
    expect(replay.body.code).toBe('MFA_CODE_INVALID');
  });

  it('kurtarma kodu kabul edilip tüketilir, yanıt kalan sayıyı içerir', async () => {
    const { recoveryCodes } = await enroll();
    const sid0 = await loginSid();
    const ok = await post('/api/admin/login/web/mfa', sid0, { recoveryCode: recoveryCodes[3].toLowerCase() });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ recoveryCodesRemaining: 9 });
    expect((await sessionOf(extractSid(ok))).body.mfa).toBe('none');

    const sid1 = await loginSid();
    const again = await post('/api/admin/login/web/mfa', sid1, { recoveryCode: recoveryCodes[3] });
    expect(again.status).toBe(400);
  });

  it('aynı oturumda 5 hatalı denemede oturum silinir (sonraki istek 401)', async () => {
    await enroll();
    const sid = await loginSid();
    const s = await sessionOf(sid);
    const send = (code) => request(app).post('/api/admin/login/web/mfa').set('Cookie', cookieOf(sid))
      .set('X-Forwarded-For', nextIp()).set('Origin', ORIGIN).set('X-CSRF-Token', s.body.csrfToken).send({ code });
    for (let i = 1; i <= 4; i += 1) {
      const res = await send('000000');
      expect(res.status).toBe(400);
      expect(res.body.attemptsRemaining).toBe(5 - i);
    }
    const fifth = await send('000000');
    expect(fifth.status).toBe(401);
    expect(fifth.body.code).toBe('WEB_SESSION_INVALID');
    expect((await sessionOf(sid)).status).toBe(401);
  });

  it('hesap başına 15 dk\'da 10 hatalı 2FA → hesap kilidi (429); oturum yenileyerek aşılamaz', async () => {
    const { secret } = await enroll();
    let lastStatus;
    for (let round = 0; round < 3 && lastStatus !== 429; round += 1) {
      const sid = await loginSid();
      const s = await sessionOf(sid);
      for (let i = 0; i < 4; i += 1) {
        const res = await request(app).post('/api/admin/login/web/mfa').set('Cookie', cookieOf(sid))
          .set('X-Forwarded-For', nextIp()).set('Origin', ORIGIN).set('X-CSRF-Token', s.body.csrfToken).send({ code: '000000' });
        lastStatus = res.status;
        if (res.status === 429) {
          expect(res.body.code).toBe('ACCOUNT_LOCKED');
          break;
        }
      }
    }
    expect(lastStatus).toBe(429);
    // Kilitliyken doğru kod da geçmez (yeni oturum açılabilse bile).
    advance(31 * 1000);
    const login = await adminLogin();
    if (login.status === 204) {
      const res = await post('/api/admin/login/web/mfa', extractSid(login), { code: totp.totpAt(secret, clock) });
      expect(res.status).toBe(429);
    } else {
      expect(login.status).toBe(429);
    }
  });

  it('2FA kurulmamış admin mfa ucunda 409 MFA_ENROLL_REQUIRED', async () => {
    const sid = await loginSid();
    const res = await post('/api/admin/login/web/mfa', sid, { code: '123456' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('MFA_ENROLL_REQUIRED');
  });

  it('kod ve kurtarma kodu birlikte → 400', async () => {
    await enroll();
    const sid = await loginSid();
    const res = await post('/api/admin/login/web/mfa', sid, { code: '123456', recoveryCode: 'AAAAA-BBBBB' });
    expect(res.status).toBe(400);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('hesap güvenliği (oturum içi)', () => {
  it('GET /api/admin/mfa özet; 2FA\'sız oturumda 403', async () => {
    const { sid } = await enroll();
    const res = await get('/api/admin/mfa', sid);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: true, recoveryCodesRemaining: 10 });
    const sid0 = await loginSid();
    expect((await get('/api/admin/mfa', sid0)).status).toBe(403);
  });

  it('kurtarma kodu yenileme: TOTP\'siz 400; başarıda eski kodlar geçersiz, 10 yeni kod', async () => {
    const { sid, secret, recoveryCodes } = await enroll();
    const bad = await post('/api/admin/login/web/mfa/recovery-codes', sid, { code: '000000' });
    expect(bad.status).toBe(400);
    advance(31 * 1000);
    const ok = await post('/api/admin/login/web/mfa/recovery-codes', sid, { code: totp.totpAt(secret, clock) });
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryCodes).toHaveLength(10);
    const sid1 = await loginSid();
    const old = await post('/api/admin/login/web/mfa', sid1, { recoveryCode: recoveryCodes[0] });
    expect(old.status).toBe(400);
    const fresh = await post('/api/admin/login/web/mfa', sid1, { recoveryCode: ok.body.recoveryCodes[0] });
    expect(fresh.status).toBe(200);
  });

  it('yeniden kurulum: şifre + e-posta kodu olmadan sır değişmez; etkinleşince eski sır geçersiz, diğer oturumlar iptal', async () => {
    const { sid, secret } = await enroll();
    const other = await fullLogin(secret);
    const before = prisma.__mfas.get('adm').secretEnc;

    const badPw = await post('/api/admin/login/web/mfa/enroll/start', sid, { password: 'yanlis-sifre-123' });
    expect(badPw.status).toBe(400);
    expect(badPw.body.code).toBe('PASSWORD_INVALID');
    expect(emailService.sendAdminMfaCodeEmail).toHaveBeenCalledTimes(1); // yalnızca ilk kayıttaki

    expect((await post('/api/admin/login/web/mfa/enroll/start', sid, { password: VALID_PW })).status).toBe(200);
    const wrongCode = await post('/api/admin/login/web/mfa/enroll/confirm', sid, { emailCode: lastEmailCode() === '000000' ? '111111' : '000000' });
    expect(wrongCode.status).toBe(400);
    expect(prisma.__mfas.get('adm').secretEnc).toBe(before);

    const confirm = await post('/api/admin/login/web/mfa/enroll/confirm', sid, { emailCode: lastEmailCode() });
    expect(confirm.status).toBe(200);
    expect(prisma.__mfas.get('adm').secretEnc).toBe(before); // henüz etkin değil
    const newSecret = totp.base32Decode(new URL(confirm.body.otpauthUri).searchParams.get('secret'));
    advance(31 * 1000);
    const act = await post('/api/admin/login/web/mfa/enroll/activate', sid, { code: totp.totpAt(newSecret, clock) });
    expect(act.status).toBe(200);
    expect(act.body.otherSessionsRevoked).toBe(true);
    expect(act.body.recoveryCodes).toEqual([]);
    const current = extractSid(act);

    expect(prisma.__mfas.get('adm').secretEnc).not.toBe(before);
    expect((await sessionOf(other)).status).toBe(401);  // diğer oturum
    expect((await sessionOf(current)).status).toBe(200); // bu oturum (yenilenmiş)

    advance(31 * 1000);
    const sid2 = await loginSid();
    expect((await post('/api/admin/login/web/mfa', sid2, { code: totp.totpAt(secret, clock) })).status).toBe(400);
    const sid3 = await loginSid();
    expect((await post('/api/admin/login/web/mfa', sid3, { code: totp.totpAt(newSecret, clock) })).status).toBe(204);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('şifre sıfırlama (ADMIN)', () => {
  it('sıfırlama bağlantısı panele gider; başarılı sıfırlama bütün web oturumlarını iptal eder, 2FA kaydını silmez', async () => {
    const { sid } = await enroll();
    const fp = await request(app).post('/api/auth/forgot-password').set('X-Forwarded-For', nextIp()).send({ email: 'admin@test.com' });
    expect(fp.status).toBe(200);
    expect(emailService.sendPasswordResetEmail).toHaveBeenCalledWith('admin@test.com', expect.any(String), expect.any(String), { role: 'ADMIN' });
    const link = jest.requireActual('../../src/services/emailService').buildPasswordResetLink('tok', 'ADMIN');
    expect(link).toBe('https://panel.test/panel/sifre-sifirla?token=tok');

    const rawToken = emailService.sendPasswordResetEmail.mock.calls[0][2];
    const reset = await request(app).post('/api/auth/reset-password').set('X-Forwarded-For', nextIp())
      .send({ token: rawToken, password: 'yeni-sifre-12345' });
    expect(reset.status).toBe(200);
    expect((await sessionOf(sid)).status).toBe(401);
    expect(prisma.__mfas.get('adm').enabledAt).toBeInstanceOf(Date);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('güvenlik olayları — sır/kod/şifre sızmaz', () => {
  it('bütün akış boyunca [SECURITY] satırlarında sır, kod veya şifre yok; beklenen olaylar var', async () => {
    const lines = [];
    jest.spyOn(console, 'warn').mockImplementation((...a) => lines.push(a.join(' ')));
    const { secret, recoveryCodes, sid } = await enroll();
    const emailCode = lastEmailCode();
    const sid0 = await loginSid();
    await post('/api/admin/login/web/mfa', sid0, { code: '000000' });
    const sid1 = await loginSid();
    await post('/api/admin/login/web/mfa', sid1, { recoveryCode: recoveryCodes[0] });
    advance(31 * 1000);
    await post('/api/admin/login/web/mfa/recovery-codes', sid, { code: totp.totpAt(secret, clock) });

    const security = lines.filter((l) => l.startsWith('[SECURITY]')).join('\n');
    for (const ev of ['ADMIN_WEB_LOGIN', 'ADMIN_MFA_ENROLLED', 'ADMIN_MFA_FAILED', 'ADMIN_MFA_VERIFIED', 'ADMIN_MFA_RECOVERY_USED', 'ADMIN_MFA_RECOVERY_REGENERATED']) {
      expect(security).toContain(`"${ev}"`);
    }
    const forbidden = [
      totp.base32Encode(secret), secret.toString('hex'), secret.toString('base64'),
      emailCode, VALID_PW, ...recoveryCodes, ...recoveryCodes.map((c) => c.replace('-', '')),
    ];
    for (const f of forbidden) expect(security).not.toContain(f);
  });
});
