// Admin API katmanı (#551-#555): uç yolları, CSRF, yoklama işareti, hata sınıflandırma,
// normalizasyon ve istemci kancaları (MFA_REQUIRED, admin giriş 401'i).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { api, configureApi, setCsrfToken, WEB_SESSION_CONTRACT } from './client';
import * as admin from './admin';
import { axiosError } from '../test/render';
import { getLastActivity, resetActivity, sessionDeadline, timeoutPhase, formatRemaining, ADMIN_IDLE_MS } from '../utils/sessionTimer';

type Handler = (config: InternalAxiosRequestConfig) => { status: number; data?: unknown };
const calls: InternalAxiosRequestConfig[] = [];
const SESSION = { user: { id: 'a', email: 'y@e.com', displayName: 'Y', role: 'ADMIN' }, csrfToken: 'fresh', mfa: 'none' };

function useAdapter(handler: Handler) {
  const adapter: AxiosAdapter = async (config) => {
    calls.push(config);
    const { status, data } = handler(config);
    const response = { data: data ?? null, status, statusText: String(status), headers: {}, config, request: {} };
    if (status >= 200 && status < 300) return response;
    throw Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, config, response, toJSON: () => ({}) });
  };
  api.defaults.adapter = adapter;
}
const csrf = (c: InternalAxiosRequestConfig) => c.headers?.get?.(WEB_SESSION_CONTRACT.csrfHeader);

beforeEach(() => {
  calls.length = 0;
  setCsrfToken('tok');
  configureApi({});
  resetActivity();
});

describe('giriş ve 2FA uçları (ADR-001 §3)', () => {
  it('şifre adımı → oturum sorgusu', async () => {
    useAdapter((c) => (c.url === WEB_SESSION_CONTRACT.session ? { status: 200, data: { ...SESSION, mfa: 'enroll' } } : { status: 204 }));
    const s = await admin.loginAdminWeb('y@e.com', 'pw');
    expect(calls[0].url).toBe('/admin/login/web');
    expect(JSON.parse(calls[0].data)).toEqual({ email: 'y@e.com', password: 'pw' });
    expect(s?.mfa).toBe('enroll');
  });

  it('admin giriş 401 global yönlendirmeyi tetiklemez (ekran ele alır)', async () => {
    const onUnauthorized = vi.fn();
    configureApi({ onUnauthorized });
    useAdapter(() => ({ status: 401, data: { error: 'Geçersiz' } }));
    await expect(admin.loginAdminWeb('a@b.co', 'x')).rejects.toBeTruthy();
    await expect(admin.verifyMfa({ code: '123456' })).rejects.toBeTruthy();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('mfa: kurtarma kodu → 200 recoveryCodesRemaining; TOTP → 204; ikisinde de oturum yeniden çekilir', async () => {
    useAdapter((c) => {
      if (c.url === WEB_SESSION_CONTRACT.session) return { status: 200, data: SESSION };
      return JSON.parse(c.data).recoveryCode ? { status: 200, data: { recoveryCodesRemaining: 3 } } : { status: 204 };
    });
    const r = await admin.verifyMfa({ recoveryCode: 'ABCD-1234' });
    expect(calls[0].url).toBe('/admin/login/web/mfa');
    expect(csrf(calls[0])).toBe('tok');
    expect(r).toEqual({ usedRecoveryCode: true, recoveryCodesRemaining: 3, sessionRefreshed: true });
    expect(calls[1].url).toBe(WEB_SESSION_CONTRACT.session);
    await expect(admin.verifyMfa({ code: '123456' })).resolves.toEqual({ usedRecoveryCode: false, recoveryCodesRemaining: null, sessionRefreshed: true });
    expect(calls[3].url).toBe(WEB_SESSION_CONTRACT.session);
  });

  it('kayıt uçları (#558 alan adları)', async () => {
    let reenroll = false;
    useAdapter((c) => {
      if (c.url === WEB_SESSION_CONTRACT.session) return { status: 200, data: SESSION };
      if (c.url?.endsWith('/start')) return { status: 200, data: { expiresInSeconds: 600 } };
      if (c.url?.endsWith('/confirm')) return { status: 200, data: { otpauthUri: 'otpauth://totp/E?secret=AB', manualEntryKey: 'AB' } };
      if (c.url?.endsWith('/activate')) return { status: 200, data: reenroll ? { recoveryCodes: [], otherSessionsRevoked: true } : { recoveryCodes: ['a', 'b'] } };
      if (c.url?.endsWith('/recovery-codes')) return { status: 200, data: { recoveryCodes: ['x'] } };
      return { status: 204 };
    });
    await expect(admin.startEnrollment()).resolves.toEqual({ expiresInSeconds: 600 });
    await admin.startEnrollment('pw');
    expect(calls.map((c) => c.url).slice(0, 2)).toEqual(['/admin/login/web/mfa/enroll/start', '/admin/login/web/mfa/enroll/start']);
    expect(JSON.parse(calls[0].data)).toEqual({});
    expect(JSON.parse(calls[1].data)).toEqual({ password: 'pw' });
    await expect(admin.confirmEnrollment('123456')).resolves.toEqual({ otpauthUri: 'otpauth://totp/E?secret=AB', manualEntryKey: 'AB' });
    expect(JSON.parse(calls[2].data)).toEqual({ emailCode: '123456' });
    await expect(admin.activateEnrollment('654321')).resolves.toEqual({ recoveryCodes: ['a', 'b'], otherSessionsRevoked: false, sessionRefreshed: true });
    reenroll = true;
    await expect(admin.activateEnrollment('654321')).resolves.toEqual({ recoveryCodes: [], otherSessionsRevoked: true, sessionRefreshed: true });
    await expect(admin.regenerateRecoveryCodes('111111')).resolves.toEqual({ recoveryCodes: ['x'] });
    expect(calls.at(-1)?.url).toBe('/admin/login/web/mfa/recovery-codes');
  });

  it('POST başarılı, oturum yenileme başarısız → kurtarma kodları ve kalan sayı YİNE döner', async () => {
    useAdapter((c) => {
      if (c.url === WEB_SESSION_CONTRACT.session) return { status: 429, data: { error: 'Çok fazla istek' } };
      if (c.url?.endsWith('/activate')) return { status: 200, data: { recoveryCodes: ['a', 'b'] } };
      return { status: 200, data: { recoveryCodesRemaining: 4 } };
    });
    await expect(admin.activateEnrollment('654321')).resolves.toEqual({ recoveryCodes: ['a', 'b'], otherSessionsRevoked: false, sessionRefreshed: false });
    await expect(admin.verifyMfa({ recoveryCode: 'X' })).resolves.toEqual({ usedRecoveryCode: true, recoveryCodesRemaining: 4, sessionRefreshed: false });
  });

  it('kurulum uçlarında 401 global yönlendirmeyi tetiklemez (tek bildirim, sihirbaz ele alır)', async () => {
    const onUnauthorized = vi.fn();
    configureApi({ onUnauthorized });
    useAdapter(() => ({ status: 401, data: { code: 'WEB_SESSION_INVALID' } }));
    await expect(admin.confirmEnrollment('123456')).rejects.toBeTruthy();
    await expect(admin.activateEnrollment('123456')).rejects.toBeTruthy();
    await expect(admin.startEnrollment()).rejects.toBeTruthy();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('PASSWORD_REQUIRED sınıflandırılır; GET /admin/mfa kalan kod sayısı', async () => {
    expect(admin.classifyMfaError(axiosError(400, { code: 'PASSWORD_REQUIRED' })).kind).toBe('passwordRequired');
    useAdapter(() => ({ status: 200, data: { enabled: true, enabledAt: '2026-11-30', recoveryCodesRemaining: 7 } }));
    await expect(admin.getMfaSummary()).resolves.toEqual({ enabled: true, enabledAt: '2026-11-30', recoveryCodesRemaining: 7 });
    expect(calls[0].url).toBe('/admin/mfa');
  });

  it('alternatif alan adları KABUL EDİLMEZ (sözleşme kesin)', async () => {
    useAdapter(() => ({ status: 200, data: { otpauthUrl: 'otpauth://totp/E?secret=AB' } }));
    await expect(admin.confirmEnrollment('123456')).rejects.toThrow(/baştan/);
  });


  it('classifyMfaError: ayrım `code` ile (statü tek başına yetmez)', () => {
    const k = (status: number, body: object) => admin.classifyMfaError(axiosError(status, body)).kind;
    expect(k(400, { code: 'MFA_CODE_INVALID', attemptsRemaining: 2 })).toBe('codeInvalid');
    expect(k(400, { code: 'EMAIL_CODE_INVALID' })).toBe('codeInvalid');
    expect(k(400, { code: 'PASSWORD_INVALID' })).toBe('passwordInvalid');
    expect(k(400, { code: 'MFA_ENROLL_NOT_STARTED' })).toBe('enrollNotStarted');
    expect(k(429, { code: 'EMAIL_THROTTLED' })).toBe('throttled');
    expect(k(429, { code: 'ACCOUNT_LOCKED' })).toBe('locked');
    expect(k(429, {})).toBe('locked');
    expect(k(503, { code: 'EMAIL_SEND_FAILED' })).toBe('sendFailed');
    expect(k(503, { code: 'MFA_NOT_CONFIGURED' })).toBe('notConfigured');
    expect(k(503, { code: 'MFA_SECRET_UNREADABLE' })).toBe('secretUnreadable');
    expect(k(409, { code: 'MFA_ALREADY_ENABLED' })).toBe('alreadyEnabled');
    expect(k(409, { code: 'MFA_ENROLL_REQUIRED' })).toBe('enrollRequired');
    expect(k(401, { code: 'WEB_SESSION_INVALID' })).toBe('sessionGone');
    expect(k(401, {})).toBe('sessionGone');
    expect(k(403, { code: 'MFA_REQUIRED' })).toBe('mfaRequired');
    expect(admin.classifyMfaError({ isAxiosError: true }).kind).toBe('network');
    const e = admin.classifyMfaError(axiosError(400, { error: 'Doğrulama kodu hatalı.', code: 'MFA_CODE_INVALID', attemptsRemaining: 2 }));
    expect(e).toEqual({ kind: 'codeInvalid', message: 'Doğrulama kodu hatalı. Kalan deneme hakkı: 2.', attemptsRemaining: 2 });
  });
});

describe('istemci kancaları', () => {
  it('#559: 403 MFA_REQUIRED (admin dışı uç dahil) → kanca + istek sonuçlanmaz (hata gösterilmez)', async () => {
    const onMfaRequired = vi.fn();
    configureApi({ onMfaRequired });
    useAdapter(() => ({ status: 403, data: { code: 'MFA_REQUIRED' } }));
    const settled = vi.fn();
    admin.getStats().then(settled, settled);
    api.get('/notifications/unread-count').then(settled, settled);
    await new Promise((r) => setTimeout(r, 20));
    expect(onMfaRequired).toHaveBeenCalledTimes(2);
    expect(settled).not.toHaveBeenCalled();
  });

  it('oturum sorgusu MFA_REQUIRED alırsa askıda kalmaz (giriş akışı ucu)', async () => {
    useAdapter(() => ({ status: 403, data: { code: 'MFA_REQUIRED' } }));
    await expect(admin.loginAdminWeb('a@b.co', 'x')).rejects.toBeTruthy();
  });

  it('rozet yoklaması tek istek (badge-counts, noTouch) etkinlik saymaz; normal istek sayar', async () => {
    useAdapter(() => ({ status: 200, data: { pendingRestaurants: 4, pendingReports: 1, pendingPlaceRequests: 2 } }));
    await expect(admin.getBadgeCounts()).resolves.toEqual({ pendingRestaurants: 4, pendingReports: 1, pendingPlaceRequests: 2 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/admin/badge-counts');
    expect(calls[0].noTouch).toBe(true);
    expect(getLastActivity()).toBe(0);
    await admin.getStats();
    expect(getLastActivity()).toBeGreaterThan(0);
  });
});

describe('yönetim uçları', () => {
  it('yollar, parametreler ve gövdeler', async () => {
    useAdapter(() => ({ status: 200, data: {} }));
    await admin.runJob('season-reset');
    await admin.getLogs({ email: 'a', startDate: '2026-11-01', endDate: '' }, 2);
    await admin.getRestaurantApplications('REJECTED', 3);
    await admin.rejectRestaurant('r 1', 'Eksik belge');
    await admin.getUsers({ role: 'RESTAURANT', search: 'ay', page: 2 });
    await admin.handleReport('x', 'warn', '  not ');
    await admin.deleteReview('rv');
    await admin.getPlaceRequests('ALL', 2);
    await admin.markPlaceRequestReviewed('p');
    await admin.getLastPlayNotification();
    const u = calls.map((c) => `${c.method?.toUpperCase()} ${c.baseURL ?? ''}|${c.url}`);
    expect(u[0]).toMatch(/POST .*\|\/admin\/jobs\/season-reset\/run$/);
    expect(calls[1].params).toEqual({ page: 2, limit: 50, email: 'a', startDate: '2026-11-01' });
    expect(calls[2].params).toEqual({ status: 'REJECTED', page: 3, limit: 20 });
    expect(calls[3].url).toBe('/admin/restaurants/r%201/reject');
    expect(JSON.parse(calls[3].data)).toEqual({ rejectionReason: 'Eksik belge' });
    expect(calls[4].params).toEqual({ role: 'RESTAURANT', page: 2, limit: 30, search: 'ay' });
    expect(JSON.parse(calls[5].data)).toEqual({ action: 'warn', actionNote: 'not' });
    expect(u[6]).toMatch(/DELETE .*\|\/admin\/reviews\/rv$/);
    expect(calls[7].params).toEqual({ page: 2 });
    expect(u[8]).toMatch(/PATCH .*\|\/admin\/place-requests\/p\/review$/);
    expect(calls[9].baseURL).toBe('');
    expect(calls[9].url).toBe('/webhooks/google-play/last');
  });

  it('levha kaynağı her zaman aynı origin ham uç (data URL değil)', () => {
    const url = admin.taxCertificateFileUrl('abc');
    expect(url).toBe('/api/admin/restaurants/abc/certificate/file');
    expect(url).not.toMatch(/^data:/);
    expect(admin.taxCertificateFileUrl('abc', true)).toBe('/api/admin/restaurants/abc/certificate/file?download=1');
  });

  it('abonelik listesi #558 sözleşmesi; kullanıcılarda role=ALL', async () => {
    const row = { id: 's', restaurantId: 'r', restaurantName: 'Kebapçı', ownerEmail: 'a@b.co', provider: 'GOOGLE_PLAY', status: 'active', startedAt: '2026-11-01', expiresAt: '2026-12-01' };
    useAdapter(() => ({ status: 200, data: { items: [row], total: 1, page: 1 } }));
    const r = await admin.getSubscriptions({ status: 'active' });
    expect(r).toEqual({ items: [row], total: 1, page: 1 });
    expect(calls[0].params).toEqual({ page: 1, status: 'active' });
    await admin.getUsers({ role: 'ALL' });
    expect(calls[1].params).toMatchObject({ role: 'ALL' });
  });
});

describe('oturum süresi (saf)', () => {
  it('30 dk boşta; 2 dk kala uyarı; mutlak bitiş önce gelirse o', () => {
    const t = 1_000_000;
    const d = sessionDeadline(t);
    // İstemci tahmini sunucunun yazma aralığı (60 sn) kadar temkinli: asla geç bitmez.
    expect(d).toBe(t + ADMIN_IDLE_MS - 60_000);
    // Sunucunun idleExpiresAt'i daha geçse (oturum sorgusu anındaki kesin değer) o kullanılır.
    expect(sessionDeadline(t, ADMIN_IDLE_MS, null, t + ADMIN_IDLE_MS)).toBe(t + ADMIN_IDLE_MS);
    expect(timeoutPhase(d - 3 * 60_000, d)).toBe('active');
    expect(timeoutPhase(d - 60_000, d)).toBe('warning');
    expect(timeoutPhase(d, d)).toBe('expired');
    expect(sessionDeadline(t, ADMIN_IDLE_MS, t + 1000)).toBe(t + 1000);
    expect(formatRemaining(105_000)).toBe('1:45');
  });
});
