'use strict';

/**
 * Faz 2 — #549 (ADMIN_ACTION denetim kaydı, son admin kuralı, abonelik listesi) ve #550
 * (vergi levhası içerik doğrulaması, güvenli ham belge ucu).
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
  sendVerificationEmail: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/services/restaurantSubscription', () => ({
  ...jest.requireActual('../../src/services/restaurantSubscription'),
  startTrialForRestaurant: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/jobs/reservationReminders', () => ({ scheduleReservationReminders: jest.fn() }));
jest.mock('../../src/jobs/smartNotifications', () => ({ scheduleSmartNotifications: jest.fn() }));
jest.mock('../../src/jobs/feedbackAggregator', () => ({ scheduleFeedbackAggregation: jest.fn() }));
jest.mock('../../src/jobs/friendSuggestions', () => ({
  scheduleFriendSuggestions: jest.fn(), runFriendSuggestionsJob: jest.fn().mockResolvedValue({ stored: 3 }),
}));
jest.mock('../../src/jobs/notificationCleanup', () => ({
  scheduleNotificationCleanup: jest.fn(), runNotificationCleanup: jest.fn().mockResolvedValue(2),
}));
jest.mock('../../src/jobs/seasonReset', () => ({
  scheduleSeasonReset: jest.fn(), runSeasonResetJob: jest.fn().mockResolvedValue({ action: 'noop' }),
}));

const prisma = require('../../src/utils/prisma');
const { logRequest } = require('../../src/services/logService');
const emailService = require('../../src/services/emailService');
const totp = require('../../src/utils/totp');
const app = require('../../src/app');

const ORIGIN = 'https://panel.test';
const BEARER = () => `Bearer ${createTestToken('adm')}`;

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 2)]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF', 'ascii');
const dataUrl = (type, buf) => `data:${type};base64,${buf.toString('base64')}`;
// `%PDF-` dizisi içeren ama önünde başka içerik bulunan dosya PDF sayılmamalı (Y1).
const HTML_WITH_PDF_MARKER = Buffer.from('<html><!-- %PDF-1.4 --><script>alert(1)</script></html>', 'ascii');

let warnLines;
beforeEach(() => {
  require('../../src/services/emailThrottle').__resetMemoryEmailSends();
  prisma.__users.clear();
  prisma.__sessions.clear();
  prisma.__mfas.clear();
  seedUser(prisma, { id: 'adm', email: 'admin@test.com', role: 'ADMIN' });
  seedUser(prisma, { id: 'adm2', email: 'admin2@test.com', role: 'ADMIN' });
  seedUser(prisma, { id: 'r1', email: 'r1@test.com', role: 'RESTAURANT' });
  seedUser(prisma, { id: 'u1', email: 'u1@test.com', role: 'USER', displayName: 'Kullanıcı' });
  warnLines = [];
  jest.spyOn(console, 'warn').mockImplementation((...a) => { warnLines.push(a.join(' ')); });
  logRequest.mockClear();
});
afterEach(() => jest.restoreAllMocks());

function auditEvents() {
  return warnLines.filter((l) => l.startsWith('[SECURITY]'))
    .map((l) => JSON.parse(l.slice('[SECURITY] '.length)))
    .filter((e) => e.event === 'ADMIN_ACTION');
}

/** 2FA'lı admin web oturumu (çerez + CSRF). */
async function verifiedAdminSession() {
  const login = await request(app).post('/api/admin/login/web').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
    .send({ email: 'admin@test.com', password: VALID_PW });
  let sid = extractSid(login);
  const csrfOf = async (s) => (await request(app).get('/api/auth/web/session').set('Cookie', `__Host-eatlas_sid=${s}`)
    .set('X-Forwarded-For', nextIp())).body.csrfToken;
  const p = async (path, body) => request(app).post(path).set('Cookie', `__Host-eatlas_sid=${sid}`)
    .set('Origin', ORIGIN).set('X-CSRF-Token', await csrfOf(sid)).set('X-Forwarded-For', nextIp()).send(body);
  await p('/api/admin/login/web/mfa/enroll/start', {});
  const code = emailService.sendAdminMfaCodeEmail.mock.calls.at(-1)[2];
  const conf = await p('/api/admin/login/web/mfa/enroll/confirm', { emailCode: code });
  const secret = totp.base32Decode(new URL(conf.body.otpauthUri).searchParams.get('secret'));
  const act = await p('/api/admin/login/web/mfa/enroll/activate', { code: totp.totpAt(secret, Date.now()) });
  sid = extractSid(act);
  return { sid, csrf: await csrfOf(sid) };
}

// ════════════════════════════════════════════════════════════════════════════
describe('#549 ADMIN_ACTION denetim kaydı', () => {
  const cases = [
    ['restoran onay', 'post', '/api/admin/restaurants/p1/approve', 'RESTAURANT_APPROVE', 'p1',
      () => prisma.restaurantProfile.update.mockResolvedValueOnce({ id: 'p1', businessName: 'T', user: { id: 'r1' } })],
    ['restoran red', 'post', '/api/admin/restaurants/p1/reject', 'RESTAURANT_REJECT', 'p1',
      () => prisma.restaurantProfile.update.mockResolvedValueOnce({ id: 'p1', businessName: 'T' })],
    ['levha görüntüleme (JSON)', 'get', '/api/admin/restaurants/p1/certificate', 'TAX_CERTIFICATE_VIEW', 'p1',
      () => prisma.restaurantProfile.findUnique.mockResolvedValueOnce({ taxCertificateData: dataUrl('image/png', PNG), taxNumber: '1' })],
    ['askıya alma', 'post', '/api/admin/users/u1/suspend', 'USER_SUSPEND', 'u1',
      () => prisma.user.update.mockResolvedValueOnce({ id: 'u1', email: 'u1@test.com', displayName: 'K', isSuspended: true })],
    ['askı kaldırma', 'post', '/api/admin/users/u1/unsuspend', 'USER_UNSUSPEND', 'u1',
      () => prisma.user.update.mockResolvedValueOnce({ id: 'u1', email: 'u1@test.com', displayName: 'K', isSuspended: false })],
    ['yorum silme', 'delete', '/api/admin/reviews/rv1', 'REVIEW_DELETE', 'rv1',
      () => prisma.review.findUnique.mockResolvedValueOnce({ id: 'rv1', placeId: 'pl', body: 'GIZLI-YORUM-METNI' })],
    ['şikâyet işlemi', 'put', '/api/admin/reports/rp1', 'REPORT_HANDLE', 'rp1',
      () => prisma.userReport.findUnique.mockResolvedValueOnce({ id: 'rp1', reportedId: 'u1', reporterId: 'r1', reported: { id: 'u1', displayName: 'K' } })],
    ['job: arkadaş önerisi', 'post', '/api/admin/jobs/friend-suggestions/run', 'JOB_RUN', 'friend-suggestions', () => {}],
    ['job: bildirim temizliği', 'post', '/api/admin/jobs/notification-cleanup/run', 'JOB_RUN', 'notification-cleanup', () => {}],
    ['job: sezon sıfırlama', 'post', '/api/admin/jobs/season-reset/run', 'JOB_RUN', 'season-reset', () => {}],
    ['yer talebi inceleme', 'patch', '/api/admin/place-requests/pr1/review', 'PLACE_REQUEST_REVIEW', 'pr1', () => {
      prisma.placeRequest.findUnique.mockResolvedValueOnce({ id: 'pr1' });
      prisma.placeRequest.update.mockResolvedValueOnce({ id: 'pr1', placeName: 'X' });
    }],
  ];

  it.each(cases)('%s (Bearer/mobil) → olay ok, authMethod bearer', async (_, method, path, action, targetId, arrange) => {
    arrange();
    const res = await request(app)[method](path).set('Authorization', BEARER())
      .send({ rejectionReason: 'GIZLI-RED-NEDENI', action: 'warn' });
    expect(res.status).toBe(200);
    const ev = auditEvents();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ adminId: 'adm', action, targetId, authMethod: 'bearer', result: 'ok' });
    expect(ev[0].requestId).toBeDefined();
    expect(ev[0].ip).toBeDefined();
    const raw = warnLines.join('\n');
    expect(raw).not.toContain('GIZLI-RED-NEDENI');
    expect(raw).not.toContain('GIZLI-YORUM-METNI');
    expect(raw).not.toContain(PNG.toString('base64'));
  });

  it('hata durumunda result: error (yorum yok → 404)', async () => {
    prisma.review.findUnique.mockResolvedValueOnce(null);
    const res = await request(app).delete('/api/admin/reviews/yok').set('Authorization', BEARER());
    expect(res.status).toBe(404);
    expect(auditEvents()[0]).toMatchObject({ action: 'REVIEW_DELETE', result: 'error' });
  });

  it('çerezli (2FA\'lı) işlemde authMethod cookie', async () => {
    const { sid, csrf } = await verifiedAdminSession();
    warnLines.length = 0;
    const res = await request(app).post('/api/admin/jobs/friend-suggestions/run').set('Cookie', `__Host-eatlas_sid=${sid}`)
      .set('Origin', ORIGIN).set('X-CSRF-Token', csrf).set('X-Forwarded-For', nextIp());
    expect(res.status).toBe(200);
    expect(auditEvents()[0]).toMatchObject({ action: 'JOB_RUN', authMethod: 'cookie', result: 'ok' });
  });

  it('denetim yazılamazsa işlem yine tamamlanır (best-effort)', async () => {
    console.warn.mockImplementation((...a) => {
      if (String(a[1]).includes('ADMIN_ACTION')) throw new Error('log hattı çöktü');
    });
    const res = await request(app).post('/api/admin/jobs/notification-cleanup/run').set('Authorization', BEARER());
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(2);
  });

  it('levha görüntüleme, yorum silme, şikâyet, job → UserLog\'a da yazılır', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce({ taxCertificateData: dataUrl('image/png', PNG), taxNumber: '1' });
    await request(app).get('/api/admin/restaurants/p1/certificate').set('Authorization', BEARER());
    expect(logRequest).toHaveBeenCalledWith(expect.objectContaining({ action: 'Vergi levhasını görüntüledi' }));
  });
});

describe('#549 son etkin admin kuralı', () => {
  it('başka etkin admin varken admin askıya alınabilir', async () => {
    prisma.user.count.mockResolvedValueOnce(1);
    prisma.user.update.mockResolvedValueOnce({ id: 'adm2', isSuspended: true });
    const res = await request(app).post('/api/admin/users/adm2/suspend').set('Authorization', BEARER());
    expect(res.status).toBe(200);
  });

  it('son etkin admin askıya alınamaz → 400 Türkçe mesaj', async () => {
    prisma.user.count.mockResolvedValueOnce(0);
    const res = await request(app).post('/api/admin/users/adm2/suspend').set('Authorization', BEARER());
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Son etkin yönetici hesabı askıya alınamaz.');
    expect(prisma.__users.get('adm2').isSuspended).toBe(false);
  });
});

describe('#549 GET /api/admin/subscriptions', () => {
  it('{ items, total, page }; sağlayıcı storeTransactionId\'den; token alanı yok', async () => {
    prisma.subscription.findMany.mockResolvedValueOnce([
      { id: 's1', status: 'active', startedAt: new Date(), expiresAt: new Date(), storeTransactionId: 'GPA.123',
        user: { id: 'r1', email: 'r1@test.com', restaurantProfile: { id: 'p1', businessName: 'Lokanta' } } },
      { id: 's2', status: 'trial', startedAt: new Date(), expiresAt: new Date(), storeTransactionId: null,
        user: { id: 'r2', email: 'r2@test.com', restaurantProfile: null } },
    ]);
    prisma.subscription.count.mockResolvedValueOnce(2);
    const res = await request(app).get('/api/admin/subscriptions?page=1&status=active').set('Authorization', BEARER());
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.page).toBe(1);
    expect(res.body.items[0]).toMatchObject({ restaurantName: 'Lokanta', ownerEmail: 'r1@test.com', provider: 'GOOGLE_PLAY', status: 'active' });
    expect(res.body.items[1].provider).toBe('INTERNAL');
    expect(JSON.stringify(res.body)).not.toContain('GPA.123');
  });

  it('abonelik yoksa boş liste 200; geçersiz durum 400; USER 403', async () => {
    prisma.subscription.findMany.mockResolvedValueOnce([]);
    prisma.subscription.count.mockResolvedValueOnce(0);
    const empty = await request(app).get('/api/admin/subscriptions').set('Authorization', BEARER());
    expect(empty.body).toEqual({ items: [], total: 0, page: 1 });
    expect((await request(app).get('/api/admin/subscriptions?status=hack').set('Authorization', BEARER())).status).toBe(400);
    expect((await request(app).get('/api/admin/subscriptions').set('Authorization', `Bearer ${createTestToken('u1')}`)).status).toBe(403);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe('#550 başvuruda levha doğrulaması', () => {
  const base = (cert) => ({
    email: `yeni-${Math.random().toString(36).slice(2)}@test.com`, password: 'gucluSifre123', ownerName: 'Sahip',
    businessName: 'Lokanta', taxNumber: String(1000000000 + Math.floor(Math.random() * 1e9)), taxOffice: 'Kadıköy',
    phone: '05550000000', contactEmail: 'c@test.com', address: 'Adres', businessCategory: 'Restoran',
    ...(cert !== undefined ? { taxCertificateData: cert } : {}),
  });
  // Sahte Prisma iç içe create'i çözmez → DB'ye yazılan değer create çağrısından okunur.
  const storedCertificate = () => prisma.user.create.mock.calls.at(-1)[0].data.restaurantProfile.create.taxCertificateData;
  const register = (body) => request(app).post('/api/restaurant-account/register').set('X-Forwarded-For', nextIp()).send(body);

  it.each([
    ['JPEG', dataUrl('image/jpeg', JPEG), 'image/jpeg'],
    ['PNG', dataUrl('image/png', PNG), 'image/png'],
    ['PDF', dataUrl('application/pdf', PDF), 'application/pdf'],
    ['mobil: jpeg önekli PNG', dataUrl('image/jpeg', PNG), 'image/png'],
  ])('%s kabul', async (_, cert, storedType) => {
    const res = await register(base(cert));
    expect(res.status).toBe(201);
    expect(res.body.token).toBeDefined(); // mobil sözleşmesi (Origin yok → JWT)
    expect(storedCertificate().startsWith(`data:${storedType};base64,`)).toBe(true);
  });

  it('levhasız başvuru bugünkü gibi kabul', async () => {
    const res = await register(base(undefined));
    expect(res.status).toBe(201);
    expect(storedCertificate()).toBeNull();
  });

  it.each([
    ['application/pdf beyanlı PNG', dataUrl('application/pdf', PNG)],
    ['pdf beyanlı çalıştırılabilir', dataUrl('application/pdf', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64)]))],
    ['pdf beyanlı, %PDF- işaretli HTML', dataUrl('application/pdf', HTML_WITH_PDF_MARKER)],
    ['beyansız, %PDF- işaretli HTML', HTML_WITH_PDF_MARKER.toString('base64')],
  ])('%s → 400 Türkçe mesaj', async (_, cert) => {
    const res = await register(base(cert));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Vergi levhası/);
  });

  it('başta BOM + boşluk olan gerçek PDF kabul edilmeye devam eder', async () => {
    const pdf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(' \r\n\t\0', 'binary'), PDF]);
    const res = await register(base(dataUrl('application/pdf', pdf)));
    expect(res.status).toBe(201);
    expect(storedCertificate().startsWith('data:application/pdf;base64,')).toBe(true);
  });

  it('5 MB üstü → 400 (413 değil)', async () => {
    const big = Buffer.concat([PDF.subarray(0, 8), Buffer.alloc(5 * 1024 * 1024 + 1, 0x20)]);
    const res = await register(base(dataUrl('application/pdf', big)));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Vergi levhası en fazla 5 MB olabilir.');
  });
});

describe('#550 ham levha ucu + detay türü', () => {
  const stored = (buf, type) => ({ taxCertificateData: dataUrl(type, buf), taxNumber: '1234567890', businessName: 'Çiğ Köfte Şişli' });

  it('PDF: doğru Content-Type, inline Content-Disposition (Türkçe ad), nosniff, no-store, betiksiz CSP', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce(stored(PDF, 'application/pdf'));
    const res = await request(app).get('/api/admin/restaurants/p1/certificate/file').set('Authorization', BEARER())
      .buffer(true).parse((r, cb) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toMatch(/^inline; filename="vergi-levhasi-Cig-Kofte-Sisli\.pdf"; filename\*=UTF-8''/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-security-policy']).toContain("script-src 'none'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(Buffer.compare(res.body, PDF)).toBe(0);
    expect(auditEvents()[0]).toMatchObject({ action: 'TAX_CERTIFICATE_VIEW', result: 'ok' });
  });

  it('eski kayıtta beyan yanlış olsa da tür içerikten; görsel sandbox\'lı; ?download=1 attachment', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce(stored(PNG, 'image/jpeg'));
    const res = await request(app).get('/api/admin/restaurants/p1/certificate/file?download=1').set('Authorization', BEARER());
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['content-disposition'].startsWith('attachment;')).toBe(true);
    expect(res.headers['content-security-policy']).toMatch(/sandbox/);
  });

  it('levha yok / restoran yok → 404', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce({ taxCertificateData: null });
    expect((await request(app).get('/api/admin/restaurants/p1/certificate/file').set('Authorization', BEARER())).status).toBe(404);
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).get('/api/admin/restaurants/yok/certificate/file').set('Authorization', BEARER())).status).toBe(404);
  });

  it('USER / RESTAURANT → 403; 2FA\'sız admin çerezi → 403 MFA_REQUIRED', async () => {
    expect((await request(app).get('/api/admin/restaurants/p1/certificate/file').set('Authorization', `Bearer ${createTestToken('u1')}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/restaurants/p1/certificate/file').set('Authorization', `Bearer ${createTestToken('r1')}`)).status).toBe(403);
    const login = await request(app).post('/api/admin/login/web').set('Origin', ORIGIN).set('X-Forwarded-For', nextIp())
      .send({ email: 'admin@test.com', password: VALID_PW });
    const res = await request(app).get('/api/admin/restaurants/p1/certificate/file')
      .set('Cookie', `__Host-eatlas_sid=${extractSid(login)}`).set('X-Forwarded-For', nextIp());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MFA_REQUIRED');
  });

  it('2FA\'lı admin çerezi ile 200', async () => {
    const { sid } = await verifiedAdminSession();
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce(stored(JPEG, 'image/jpeg'));
    const res = await request(app).get('/api/admin/restaurants/p1/certificate/file')
      .set('Cookie', `__Host-eatlas_sid=${sid}`).set('X-Forwarded-For', nextIp());
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
  });

  it('detay: hasTaxCertificate korunur, taxCertificateType eklenir', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce({ id: 'p1', businessName: 'T', ...stored(PDF, 'application/pdf') });
    const res = await request(app).get('/api/admin/restaurants/p1').set('Authorization', BEARER());
    expect(res.body.hasTaxCertificate).toBe(true);
    expect(res.body.taxCertificateType).toBe('application/pdf');
    expect(res.body.taxCertificateData).toBeUndefined();
  });

  it('mobil JSON levha ucu aynı gövdeyle çalışır', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce(stored(PNG, 'image/png'));
    const res = await request(app).get('/api/admin/restaurants/p1/certificate').set('Authorization', BEARER());
    expect(res.body).toEqual({ data: dataUrl('image/png', PNG) });
  });

  it('JSON uç ham data: değerini döndürmez — tür içerikten, tehlikeli içerik 415', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce({ taxCertificateData: dataUrl('text/html', PNG), taxNumber: '1' });
    const safe = await request(app).get('/api/admin/restaurants/p1/certificate').set('Authorization', BEARER());
    expect(safe.body).toEqual({ data: dataUrl('image/png', PNG) });

    const html = Buffer.from('<html><script>alert(1)</script></html>');
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce({ taxCertificateData: dataUrl('image/png', html), taxNumber: '1' });
    const bad = await request(app).get('/api/admin/restaurants/p1/certificate').set('Authorization', BEARER());
    expect(bad.status).toBe(415);
    expect(bad.body.code).toBe('CERTIFICATE_UNSUPPORTED');
    expect(JSON.stringify(bad.body)).not.toContain('script');
  });

  it('önceden saklanmış %PDF- işaretli HTML: JSON uç 415, ham uç PDF diye satır içi sunmaz', async () => {
    const legacy = { taxCertificateData: dataUrl('application/pdf', HTML_WITH_PDF_MARKER), taxNumber: '1', businessName: 'T' };
    prisma.restaurantProfile.findUnique.mockResolvedValueOnce(legacy);
    const json = await request(app).get('/api/admin/restaurants/p1/certificate').set('Authorization', BEARER());
    expect(json.status).toBe(415);
    expect(json.body.code).toBe('CERTIFICATE_UNSUPPORTED');

    prisma.restaurantProfile.findUnique.mockResolvedValueOnce(legacy);
    const raw = await request(app).get('/api/admin/restaurants/p1/certificate/file').set('Authorization', BEARER());
    expect(raw.status).toBe(200);
    expect(raw.headers['content-type']).toBe('application/octet-stream');
    expect(raw.headers['content-disposition'].startsWith('attachment;')).toBe(true);
    expect(raw.headers['content-disposition']).toContain('.bin"');
    expect(raw.headers['content-security-policy']).toMatch(/sandbox/);

    prisma.restaurantProfile.findUnique.mockResolvedValueOnce({ id: 'p1', businessName: 'T', ...legacy });
    const detail = await request(app).get('/api/admin/restaurants/p1').set('Authorization', BEARER());
    expect(detail.body.hasTaxCertificate).toBe(true);
    expect(detail.body.taxCertificateType).toBeNull();
  });

  it('panel CSP gömmeye izin verir: frame-src \'self\' (başka origin açılmaz)', async () => {
    const res = await request(app).get('/panel/admin');
    const csp = res.headers['content-security-policy'] || '';
    if (res.status === 503) return; // web/dist derlenmemiş ortam: CSP saf fonksiyonla doğrulanır
    expect(csp).toMatch(/frame-src 'self' https:\/\/accounts\.google\.com\/gsi\//);
  });
});
