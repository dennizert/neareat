'use strict';

/** #547 kapıları (saf), admin oturum süreleri, panel CSP, operasyon komutu sarmalayıcıları. */

jest.mock('../../../src/middleware/securityLogger', () => ({
  logSecurityEvent: jest.fn(),
  EVENTS: new Proxy({}, { get: (_, k) => k }),
}));
jest.mock('../../../src/services/adminOpsService', () => ({ createAdmin: jest.fn(), resetAdminMfa: jest.fn() }));
jest.mock('../../../src/utils/prisma', () => ({ $disconnect: jest.fn().mockResolvedValue() }));

const { logSecurityEvent } = require('../../../src/middleware/securityLogger');
const gate = require('../../../src/middleware/adminGate');
const ws = require('../../../src/services/webSessionService');
const { buildPanelCspDirectives } = require('../../../src/routes/panel');
const ops = require('../../../src/services/adminOpsService');
const createCli = require('../../../scripts/admin-create');
const resetCli = require('../../../scripts/admin-mfa-reset');

function res() {
  return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}

afterEach(() => { delete process.env.ADMIN_WEB_ONLY; jest.clearAllMocks(); });

describe('requireAdminMfa', () => {
  it('Bearer muaf; çerez + mfaVerifiedAt geçer; çerez + boş → 403 MFA_REQUIRED', () => {
    const next = jest.fn();
    gate.requireAdminMfa({ authMethod: undefined }, res(), next);
    gate.requireAdminMfa({ authMethod: 'cookie', webSession: { mfaVerifiedAt: new Date() } }, res(), next);
    expect(next).toHaveBeenCalledTimes(2);
    const r = res();
    gate.requireAdminMfa({ authMethod: 'cookie', webSession: { mfaVerifiedAt: null }, user: { id: 'a' }, originalUrl: '/api/admin/stats' }, r, next);
    expect(r.statusCode).toBe(403);
    expect(r.body.code).toBe('MFA_REQUIRED');
  });
});

describe('adminWebOnlyGuard', () => {
  const bearerReq = { headers: { authorization: 'Bearer x' }, originalUrl: '/api/admin/stats', method: 'GET' };

  it('varsayılan KAPALI: Bearer geçer', () => {
    const next = jest.fn();
    gate.adminWebOnlyGuard()(bearerReq, res(), next);
    expect(next).toHaveBeenCalled();
  });

  it('açıkken Bearer → 403 + ADMIN_BEARER_REJECTED; çerezli istek geçer', () => {
    process.env.ADMIN_WEB_ONLY = 'true';
    const r = res();
    gate.adminWebOnlyGuard()(bearerReq, r, jest.fn());
    expect(r.statusCode).toBe(403);
    expect(r.body.code).toBe('ADMIN_WEB_ONLY');
    expect(logSecurityEvent).toHaveBeenCalledWith('ADMIN_BEARER_REJECTED', expect.any(Object));
    const next = jest.fn();
    gate.adminWebOnlyGuard()({ headers: { cookie: 'x' } }, res(), next);
    expect(next).toHaveBeenCalled();
  });

  it('always: başlıksız mobil login de reddedilir', () => {
    process.env.ADMIN_WEB_ONLY = 'TRUE';
    const r = res();
    gate.adminWebOnlyGuard({ always: true })({ headers: {} }, r, jest.fn());
    expect(r.statusCode).toBe(403);
  });
});

describe('admin oturum süreleri', () => {
  afterEach(() => {
    delete process.env.WEB_SESSION_ADMIN_IDLE_MINUTES;
    delete process.env.WEB_SESSION_ADMIN_ABSOLUTE_HOURS;
  });
  it('varsayılan 30 dk / 8 sa; env ile ayarlanır; restoran değişmez', () => {
    expect(ws.getSessionDurations('ADMIN')).toEqual({ idleMs: 30 * 60e3, absoluteMs: 8 * 3600e3 });
    expect(ws.getSessionDurations()).toEqual({ idleMs: 72 * 3600e3, absoluteMs: 14 * 24 * 3600e3 });
    process.env.WEB_SESSION_ADMIN_IDLE_MINUTES = '15';
    process.env.WEB_SESSION_ADMIN_ABSOLUTE_HOURS = '4';
    expect(ws.getSessionDurations('ADMIN')).toEqual({ idleMs: 15 * 60e3, absoluteMs: 4 * 3600e3 });
  });
  it('lastSeenAt yazma aralığı admin\'de 1 dk, restoranda 5 dk', () => {
    expect(ws.touchIntervalFor('ADMIN')).toBe(60e3);
    expect(ws.touchIntervalFor('RESTAURANT')).toBe(5 * 60e3);
  });
  it('rol kolonu boş Faz 1 satırı RESTAURANT sayılır', () => {
    expect(ws.sessionRole({ role: null })).toBe('RESTAURANT');
    expect(ws.sessionRole({ role: 'ADMIN' })).toBe('ADMIN');
  });
});

describe('panel CSP (#550)', () => {
  it('frame-src yalnızca self + GIS; frame-ancestors none kalır', () => {
    const d = buildPanelCspDirectives({});
    expect(d.frameSrc).toEqual(["'self'", 'https://accounts.google.com/gsi/']);
    expect(d.frameAncestors).toEqual(["'none'"]);
  });
});

describe('operasyon komutları', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('admin:create şifreyi argümandan değil soru ile alır; uyuşmazlıkta 1', async () => {
    const ask = jest.fn().mockResolvedValueOnce('sifre-12345').mockResolvedValueOnce('baska-12345');
    expect(await createCli.main(['node', 's', 'a@b.co', 'Ad'], { ask })).toBe(1);
    expect(ops.createAdmin).not.toHaveBeenCalled();
  });

  it('admin:create başarı 0, mevcut e-posta 2', async () => {
    const ask = jest.fn().mockResolvedValue('sifre-12345');
    ops.createAdmin.mockResolvedValueOnce({ ok: true, user: { email: 'a@b.co' } });
    expect(await createCli.main(['node', 's', 'a@b.co', 'Görünen', 'Ad'], { ask })).toBe(0);
    expect(ops.createAdmin).toHaveBeenCalledWith({ email: 'a@b.co', displayName: 'Görünen Ad', password: 'sifre-12345' });
    ops.createAdmin.mockResolvedValueOnce({ ok: false, code: 'EMAIL_EXISTS' });
    expect(await createCli.main(['node', 's', 'a@b.co', 'Ad'], { ask })).toBe(2);
  });

  it('admin:create borudan iki satır okur (printf \'p\\np\\n\' |)', async () => {
    const { PassThrough } = require('stream');
    const input = new PassThrough();
    input.end('sifre-12345\nsifre-12345\n');
    ops.createAdmin.mockResolvedValueOnce({ ok: true, user: { email: 'a@b.co' } });
    expect(await createCli.main(['node', 's', 'a@b.co', 'Ad'], { input, output: new PassThrough() })).toBe(0);
    expect(ops.createAdmin).toHaveBeenCalledWith({ email: 'a@b.co', displayName: 'Ad', password: 'sifre-12345' });
  });

  it('admin:create borudan eksik girdi → açık hata, çıkış 1, admin oluşmaz', async () => {
    const { PassThrough } = require('stream');
    const input = new PassThrough();
    input.end('yalniz-bir-satir\n');
    expect(await createCli.main(['node', 's', 'a@b.co', 'Ad'], { input, output: new PassThrough() })).toBe(1);
    expect(ops.createAdmin).not.toHaveBeenCalled();
    expect(console.error.mock.calls.flat().join(' ')).toContain('Şifre okunamadı');
  });

  it('admin:mfa-reset: kullanım 1, ADMIN değil 2, başarı 0', async () => {
    expect(await resetCli.main(['node', 's'])).toBe(1);
    ops.resetAdminMfa.mockResolvedValueOnce({ ok: false, code: 'NOT_ADMIN' });
    expect(await resetCli.main(['node', 's', 'x@y.co'])).toBe(2);
    ops.resetAdminMfa.mockResolvedValueOnce({ ok: true, mfaDeleted: 1, sessionsRevoked: 2 });
    expect(await resetCli.main(['node', 's', 'x@y.co'])).toBe(0);
  });
});
