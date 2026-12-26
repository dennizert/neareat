'use strict';

/**
 * Faz 2 düzeltme turu (PR #558): #559 2FA'sız admin çerezi izin listesi, son etkin admin
 * (O2), #561 IP sınırı yalnız şifre adımında, O1 hesap başı 2FA hakkının karşılaştırmadan
 * önce atomik harcanması, sistem hatasının hak düşürmemesi, süresi dolmuş oturumda rozet ucu.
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
}));
jest.mock('../../src/jobs/reservationReminders', () => ({ scheduleReservationReminders: jest.fn() }));
jest.mock('../../src/jobs/smartNotifications', () => ({ scheduleSmartNotifications: jest.fn() }));
jest.mock('../../src/jobs/feedbackAggregator', () => ({ scheduleFeedbackAggregation: jest.fn() }));
jest.mock('../../src/jobs/friendSuggestions', () => ({ scheduleFriendSuggestions: jest.fn(), runFriendSuggestionsJob: jest.fn() }));

const prisma = require('../../src/utils/prisma');
const emailService = require('../../src/services/emailService');
const mfaSvc = require('../../src/services/adminMfaService');
const { __resetMemoryMfaFails } = require('../../src/services/loginAttempts');
const { __resetMemoryEmailSends } = require('../../src/services/emailThrottle');
const { sessionKey } = require('../../src/services/webSessionService');
const totp = require('../../src/utils/totp');
const app = require('../../src/app');

const ORIGIN = 'https://panel.test';
const MIN = 60 * 1000;

let clock;
beforeEach(() => {
  clock = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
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
afterEach(() => { jest.restoreAllMocks(); delete process.env.ADMIN_WEB_ONLY; });
const advance = (ms) => { clock += ms; };

const cookieOf = (sid) => `__Host-eatlas_sid=${encodeURIComponent(sid)}`;
const get = (path, sid, ip = nextIp()) => request(app).get(path).set('Cookie', cookieOf(sid)).set('X-Forwarded-For', ip);
const sessionOf = (sid, ip) => get('/api/auth/web/session', sid, ip);

async function send(method, path, sid, body = {}, ip = nextIp()) {
  const s = await sessionOf(sid, ip);
  return request(app)[method](path).set('Cookie', cookieOf(sid)).set('X-Forwarded-For', ip)
    .set('Origin', ORIGIN).set('X-CSRF-Token', s.body.csrfToken).send(body);
}
const post = (path, sid, body, ip) => send('post', path, sid, body, ip);

function pwLogin(password = VALID_PW, ip = nextIp()) {
  return request(app).post('/api/admin/login/web').set('Origin', ORIGIN).set('X-Forwarded-For', ip)
    .send({ email: 'admin@test.com', password });
}

async function loginSid() {
  const res = await pwLogin();
  expect(res.status).toBe(204);
  return extractSid(res);
}

const lastEmailCode = () => emailService.sendAdminMfaCodeEmail.mock.calls.at(-1)[2];

async function enroll() {
  const sid0 = await loginSid();
  await post('/api/admin/login/web/mfa/enroll/start', sid0);
  const conf = await post('/api/admin/login/web/mfa/enroll/confirm', sid0, { emailCode: lastEmailCode() });
  const secret = totp.base32Decode(new URL(conf.body.otpauthUri).searchParams.get('secret'));
  const act = await post('/api/admin/login/web/mfa/enroll/activate', sid0, { code: totp.totpAt(secret, clock) });
  expect(act.status).toBe(200);
  return { sid: extractSid(act), secret };
}

async function fullLogin(secret) {
  advance(31 * 1000);
  const sid0 = await loginSid();
  const res = await post('/api/admin/login/web/mfa', sid0, { code: totp.totpAt(secret, clock) });
  expect(res.status).toBe(204);
  return extractSid(res);
}

// ════════════════════════════════════════════════════════════════════════════
describe('#559 — 2FA\'sız admin çerezi yalnızca izin listesindeki uçlara erişir', () => {
  it.each([
    ['delete', '/api/auth/account'],
    ['put', '/api/profile/me'],
    ['post', '/api/auth/web/logout-all'],
  ])('%s %s → 403 MFA_REQUIRED, hiçbir şey değişmez', async (method, path) => {
    const { secret } = await enroll();
    const verified = await fullLogin(secret);
    advance(31 * 1000);
    const pending = await loginSid(); // şifre adımı geçti, 2FA yok
    const res = await send(method, path, pending, { displayName: 'Saldırgan' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MFA_REQUIRED');
    expect(prisma.__users.has('adm')).toBe(true);
    expect(prisma.__users.get('adm').displayName).toBe('Yönetici');
    expect((await sessionOf(verified)).status).toBe(200); // logout-all diğer oturumu kapatmadı
  });

  it('okuma uçları da kapalı (GET /api/auth/me); kurulum yokken de (mfa: enroll)', async () => {
    const pending = await loginSid();
    const res = await get('/api/auth/me', pending);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MFA_REQUIRED');
  });

  it('izin listesi çalışır: oturum okuma ve kendi oturumundan çıkış', async () => {
    const pending = await loginSid();
    expect((await sessionOf(pending)).status).toBe(200);
    const out = await post('/api/auth/web/logout', pending);
    expect(out.status).toBe(204);
    expect((await sessionOf(pending)).status).toBe(401);
  });

  it('ADMIN_WEB_ONLY\'den bağımsız', async () => {
    process.env.ADMIN_WEB_ONLY = 'true';
    const pending = await loginSid();
    expect((await get('/api/auth/me', pending)).status).toBe(403);
  });

  it('2FA\'lı admin ve restoran çerezi admin dışı uçları kullanabilir', async () => {
    const { sid } = await enroll();
    expect((await get('/api/auth/me', sid)).status).toBe(200);
    const r = await request(app).post('/api/auth/web/login').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
      .send({ email: 'r1@test.com', password: VALID_PW });
    expect((await get('/api/auth/me', extractSid(r))).status).toBe(200);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('O2 — son etkin admin', () => {
  it('çerezle hesap silme: başka etkin admin yoksa 400 LAST_ACTIVE_ADMIN', async () => {
    const { sid } = await enroll();
    prisma.user.count.mockResolvedValueOnce(0);
    const res = await send('delete', '/api/auth/account', sid);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('LAST_ACTIVE_ADMIN');
    expect(prisma.__users.has('adm')).toBe(true);
    expect((await sessionOf(sid)).status).toBe(200);
  });

  it('başka etkin admin varken silinebilir', async () => {
    const { sid } = await enroll();
    const res = await send('delete', '/api/auth/account', sid);
    expect(res.status).toBe(200);
    expect(prisma.__users.has('adm')).toBe(false);
  });

  it('Bearer (mobil) son admin de silinemez', async () => {
    prisma.user.count.mockResolvedValueOnce(0);
    const res = await request(app).delete('/api/auth/account').set('Authorization', `Bearer ${createTestToken('adm')}`)
      .set('X-Forwarded-For', nextIp());
    expect(res.status).toBe(400);
    expect(prisma.__users.has('adm')).toBe(true);
  });

  it('şikâyetle askı: kendini askıya alamaz', async () => {
    prisma.userReport.findUnique.mockResolvedValueOnce({ id: 'rp', reportedId: 'adm', reporterId: 'u1', reported: { id: 'adm', displayName: 'Y' } });
    const res = await request(app).put('/api/admin/reports/rp').set('Authorization', `Bearer ${createTestToken('adm')}`)
      .send({ action: 'suspend' });
    expect(res.status).toBe(400);
    expect(prisma.__users.get('adm').isSuspended).toBe(false);
  });

  it('şikâyetle askı: son etkin admin askıya alınamaz; başka admin varken alınabilir', async () => {
    const report = { id: 'rp', reportedId: 'adm2', reporterId: 'u1', reported: { id: 'adm2', displayName: 'Y2' } };
    prisma.userReport.findUnique.mockResolvedValueOnce(report);
    prisma.user.count.mockResolvedValueOnce(0);
    const blocked = await request(app).put('/api/admin/reports/rp').set('Authorization', `Bearer ${createTestToken('adm')}`)
      .send({ action: 'suspend' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.code).toBe('LAST_ACTIVE_ADMIN');
    expect(prisma.__users.get('adm2').isSuspended).toBe(false);

    prisma.userReport.findUnique.mockResolvedValueOnce(report);
    const ok = await request(app).put('/api/admin/reports/rp').set('Authorization', `Bearer ${createTestToken('adm')}`)
      .send({ action: 'suspend' });
    expect(ok.status).toBe(200);
    expect(prisma.__users.get('adm2').isSuspended).toBe(true);
  });

  it('askı/silme kontrolü + yazma advisory kilidi altında tek transaction\'da', async () => {
    await request(app).post('/api/admin/users/adm2/suspend').set('Authorization', `Bearer ${createTestToken('adm')}`);
    expect(prisma.$transaction).toHaveBeenCalled();
    const lockSql = prisma.$executeRaw.mock.calls.map(([strings]) => [].concat(strings).join('?'));
    expect(lockSql.some((q) => q.includes('pg_advisory_xact_lock'))).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('#561 — IP sınırı yalnızca şifre adımında', () => {
  it('aynı IP\'den kurulum + yazım hataları + yeniden giriş (>10 /api/admin/login* isteği) kilitlenmez', async () => {
    const IP = '10.99.0.1';
    expect((await pwLogin('yanlis-sifre-1', IP)).status).toBe(401);
    let sid = extractSid(await pwLogin(VALID_PW, IP));
    expect((await post('/api/admin/login/web/mfa/enroll/start', sid, {}, IP)).status).toBe(200);
    const code = lastEmailCode();
    expect((await post('/api/admin/login/web/mfa/enroll/confirm', sid, { emailCode: code === '000000' ? '111111' : '000000' }, IP)).status).toBe(400);
    const conf = await post('/api/admin/login/web/mfa/enroll/confirm', sid, { emailCode: code }, IP);
    const secret = totp.base32Decode(new URL(conf.body.otpauthUri).searchParams.get('secret'));
    expect((await post('/api/admin/login/web/mfa/enroll/activate', sid, { code: '000000' }, IP)).status).toBe(400);
    sid = extractSid(await post('/api/admin/login/web/mfa/enroll/activate', sid, { code: totp.totpAt(secret, clock) }, IP));
    advance(31 * 1000);
    expect((await post('/api/admin/login/web/mfa/recovery-codes', sid, { code: '000000' }, IP)).status).toBe(400);
    expect((await post('/api/admin/login/web/mfa/recovery-codes', sid, { code: totp.totpAt(secret, clock) }, IP)).status).toBe(200);
    advance(31 * 1000);
    const sid2 = extractSid(await pwLogin(VALID_PW, IP));
    expect((await post('/api/admin/login/web/mfa', sid2, { code: '000000' }, IP)).status).toBe(400);
    const ok = await post('/api/admin/login/web/mfa', sid2, { code: totp.totpAt(secret, clock) }, IP);
    expect(ok.status).toBe(204); // 12. /api/admin/login* isteği — önceden 429 alıyordu
  });

  it('şifre adımı hâlâ IP başına 10/15 dk; 429 gövdesinde RATE_LIMITED kodu', async () => {
    const IP = '10.99.0.2';
    let last;
    for (let i = 0; i < 11; i += 1) last = await pwLogin(`yanlis-${i}`, IP);
    expect(last.status).toBe(429);
    expect(last.body.code).toBe('RATE_LIMITED');
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('O1 — hesap başı 2FA hakkı karşılaştırmadan önce atomik', () => {
  it('6 oturumdan 24 paralel yanlış kod → en çok 10 kod karşılaştırılır, hesap kilitlenir', async () => {
    await enroll();
    const prepared = [];
    for (let i = 0; i < 6; i += 1) {
      const sid = await loginSid();
      prepared.push({ sid, csrf: (await sessionOf(sid)).body.csrfToken });
    }
    const spy = jest.spyOn(mfaSvc, 'verifyUserTotp');
    const reqs = [];
    for (const { sid, csrf } of prepared) {
      for (let k = 0; k < 4; k += 1) {
        reqs.push(request(app).post('/api/admin/login/web/mfa').set('Cookie', cookieOf(sid)).set('X-Forwarded-For', nextIp())
          .set('Origin', ORIGIN).set('X-CSRF-Token', csrf).send({ code: '000000' }));
      }
    }
    const results = await Promise.all(reqs);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(10);
    expect(results.some((r) => r.status === 429 && r.body.code === 'ACCOUNT_LOCKED')).toBe(true);
  });

  it('enroll/activate: 20 paralel yanlış kod → en çok 5 karşılaştırma (oturum sınırı)', async () => {
    const sid = await loginSid();
    await post('/api/admin/login/web/mfa/enroll/start', sid);
    await post('/api/admin/login/web/mfa/enroll/confirm', sid, { emailCode: lastEmailCode() });
    const csrf = (await sessionOf(sid)).body.csrfToken;
    const spy = jest.spyOn(mfaSvc, 'activatePendingSecret');
    await Promise.all(Array.from({ length: 20 }, () => request(app).post('/api/admin/login/web/mfa/enroll/activate')
      .set('Cookie', cookieOf(sid)).set('X-Forwarded-For', nextIp()).set('Origin', ORIGIN).set('X-CSRF-Token', csrf)
      .send({ code: '000000' })));
    expect(spy.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it('sistem kaynaklı conflict hakkı düşürmez → 409 MFA_CONFLICT', async () => {
    const sid = await loginSid();
    await post('/api/admin/login/web/mfa/enroll/start', sid);
    await post('/api/admin/login/web/mfa/enroll/confirm', sid, { emailCode: lastEmailCode() });
    jest.spyOn(mfaSvc, 'activatePendingSecret').mockResolvedValueOnce({ ok: false, reason: 'conflict' });
    const res = await post('/api/admin/login/web/mfa/enroll/activate', sid, { code: '123456' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('MFA_CONFLICT');
    expect(prisma.__sessions.get(sessionKey(sid)).mfaFailedAttempts).toBe(0);
  });

  it('sır çözülemezse (503) hak düşmez', async () => {
    const { secret } = await enroll();
    advance(31 * 1000);
    const sid = await loginSid();
    const key = process.env.MFA_ENCRYPTION_KEY;
    process.env.MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
    try {
      const res = await post('/api/admin/login/web/mfa', sid, { code: totp.totpAt(secret, clock) });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('MFA_SECRET_UNREADABLE');
      expect(prisma.__sessions.get(sessionKey(sid)).mfaFailedAttempts).toBe(0);
    } finally {
      process.env.MFA_ENCRYPTION_KEY = key;
    }
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('#547 yorumu — süresi dolmuş oturumda rozet ucu', () => {
  it('500 değil 401 WEB_SESSION_INVALID', async () => {
    const { sid } = await enroll();
    advance(31 * MIN);
    const res = await get('/api/admin/badge-counts', sid);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('WEB_SESSION_INVALID');
  });
});
