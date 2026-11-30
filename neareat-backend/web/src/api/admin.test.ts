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

  it('mfa: CSRF başlığıyla gider, kurtarma kodunda kalan sayı okunur, sonra CSRF yenilenir', async () => {
    useAdapter((c) => (c.url === WEB_SESSION_CONTRACT.session ? { status: 200, data: SESSION } : { status: 200, data: { remainingRecoveryCodes: 3 } }));
    const r = await admin.verifyMfa({ recoveryCode: 'ABCD-1234' });
    expect(calls[0].url).toBe('/admin/login/web/mfa');
    expect(csrf(calls[0])).toBe('tok');
    expect(r).toEqual({ usedRecoveryCode: true, remainingRecoveryCodes: 3 });
    expect(calls[1].url).toBe(WEB_SESSION_CONTRACT.session);
  });

  it('kayıt uçları ve URI/kod normalizasyonu', async () => {
    useAdapter((c) => {
      if (c.url === WEB_SESSION_CONTRACT.session) return { status: 200, data: SESSION };
      if (c.url?.endsWith('/confirm')) return { status: 200, data: { otpauthUrl: 'otpauth://totp/E?secret=AB' } };
      if (c.url?.endsWith('/activate')) return { status: 200, data: { codes: ['a', 'b'] } };
      return { status: 204 };
    });
    await admin.startEnrollment();
    await admin.startEnrollment('pw');
    expect(calls.map((c) => c.url).slice(0, 2)).toEqual(['/admin/login/web/mfa/enroll/start', '/admin/login/web/mfa/enroll/start']);
    expect(JSON.parse(calls[1].data)).toEqual({ password: 'pw' });
    await expect(admin.confirmEnrollment('123456')).resolves.toBe('otpauth://totp/E?secret=AB');
    await expect(admin.activateEnrollment('654321')).resolves.toEqual({ recoveryCodes: ['a', 'b'] });
  });

  it('URI yoksa açık hata', async () => {
    useAdapter(() => ({ status: 200, data: {} }));
    await expect(admin.confirmEnrollment('123456')).rejects.toThrow(/baştan/);
  });

  it('classifyMfaError', () => {
    expect(admin.classifyMfaError(axiosError(400, {}))).toBe('invalid');
    expect(admin.classifyMfaError(axiosError(400, { code: 'EMAIL_CODE_EXPIRED' }))).toBe('expired');
    expect(admin.classifyMfaError(axiosError(401, {}))).toBe('sessionGone');
    expect(admin.classifyMfaError(axiosError(429, {}))).toBe('locked');
    expect(admin.classifyMfaError(axiosError(409, {}))).toBe('conflict');
    expect(admin.classifyMfaError(axiosError(503, {}))).toBe('unavailable');
    expect(admin.classifyMfaError({ isAxiosError: true })).toBe('network');
    expect(admin.mfaErrorMessage('unavailable', axiosError(503, { error: 'Kod gönderilemedi' }))).toBe('Kod gönderilemedi');
  });
});

describe('istemci kancaları', () => {
  it('403 MFA_REQUIRED → onMfaRequired', async () => {
    const onMfaRequired = vi.fn();
    configureApi({ onMfaRequired });
    useAdapter(() => ({ status: 403, data: { code: 'MFA_REQUIRED' } }));
    await expect(admin.getStats()).rejects.toBeTruthy();
    expect(onMfaRequired).toHaveBeenCalledTimes(1);
  });

  it('yoklama (noTouch) etkinlik saymaz; normal istek sayar', async () => {
    useAdapter(() => ({ status: 200, data: { total: 4 } }));
    await expect(admin.getPendingApplicationCount()).resolves.toBe(4);
    await expect(admin.getPendingReportCount()).resolves.toBe(4);
    expect(calls[0].noTouch).toBe(true);
    expect(calls[0].params).toMatchObject({ status: 'PENDING', limit: 1 });
    expect(calls[1].url).toBe('/admin/reports');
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
  });

  it('abonelik satırı normalizasyonu (alan adı farklarına dayanıklı)', async () => {
    useAdapter(() => ({ status: 200, data: { items: [{ id: 's', restaurant: { businessName: 'Kebapçı' }, user: { email: 'a@b.co' }, provider: 'GOOGLE_PLAY', status: 'active', expiresAt: '2026-12-01' }], total: 1, page: 1 } }));
    const r = await admin.getSubscriptions({ status: 'active' });
    expect(r.items[0]).toEqual({ id: 's', restaurantName: 'Kebapçı', ownerEmail: 'a@b.co', provider: 'GOOGLE_PLAY', status: 'active', expiresAt: '2026-12-01' });
    expect(calls[0].params).toEqual({ page: 1, status: 'active' });
  });
});

describe('oturum süresi (saf)', () => {
  it('30 dk boşta; 2 dk kala uyarı; mutlak bitiş önce gelirse o', () => {
    const t = 1_000_000;
    const d = sessionDeadline(t);
    expect(d).toBe(t + ADMIN_IDLE_MS);
    expect(timeoutPhase(d - 3 * 60_000, d)).toBe('active');
    expect(timeoutPhase(d - 60_000, d)).toBe('warning');
    expect(timeoutPhase(d, d)).toBe('expired');
    expect(sessionDeadline(t, ADMIN_IDLE_MS, t + 1000)).toBe(t + 1000);
    expect(formatRemaining(105_000)).toBe('1:45');
  });
});
