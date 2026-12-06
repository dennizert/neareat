// #551: admin korumaları, giriş, 2FA kurulumu, TOTP / kurtarma kodu, hesap güvenliği, süre uyarısı.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState as useStateShim } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axiosError, renderRoute, signIn, signOut } from '../../test/render';
import { adminSession, renderApp, signInAdmin } from '../../test/admin';
import { useSessionStore } from '../../store/sessionStore';
import { useToastStore } from '../../store/toastStore';

vi.mock('../../api/admin', async (orig) => {
  const real = await orig<typeof import('../../api/admin')>();
  return {
    ...real,
    loginAdminWeb: vi.fn(),
    verifyMfa: vi.fn(),
    startEnrollment: vi.fn(),
    confirmEnrollment: vi.fn(),
    activateEnrollment: vi.fn(),
    regenerateRecoveryCodes: vi.fn(),
    getBadgeCounts: vi.fn().mockResolvedValue({ pendingRestaurants: 0, pendingReports: 0, pendingPlaceRequests: 0 }),
    getMfaSummary: vi.fn().mockResolvedValue({ enabled: true, enabledAt: null, recoveryCodesRemaining: 10 }),
    // Kabuk içindeki sayfalar ağa çıkmasın.
    getMetrics: vi.fn().mockRejectedValue(new Error('x')),
    getStats: vi.fn().mockRejectedValue(new Error('x')),
    getFunnelSummary: vi.fn().mockRejectedValue(new Error('x')),
    getLogs: vi.fn().mockResolvedValue({ logs: [], total: 0, page: 1, limit: 50 }),
    getRestaurantApplications: vi.fn().mockRejectedValue(new Error('x')),
    getUsers: vi.fn().mockRejectedValue(new Error('x')),
    getReports: vi.fn().mockRejectedValue(new Error('x')),
    getRecentReviews: vi.fn().mockRejectedValue(new Error('x')),
    getPlaceRequests: vi.fn().mockRejectedValue(new Error('x')),
    getSubscriptions: vi.fn().mockRejectedValue(new Error('x')),
    getLastPlayNotification: vi.fn().mockRejectedValue(new Error('x')),
  };
});
vi.mock('../../api/client', async (orig) => {
  const real = await orig<typeof import('../../api/client')>();
  return { ...real, logout: vi.fn().mockResolvedValue(undefined), logoutAll: vi.fn().mockResolvedValue(undefined), fetchSession: vi.fn() };
});
vi.mock('../../components/GoogleSignInButton', () => ({ GoogleSignInButton: () => null }));

import * as admin from '../../api/admin';
import * as client from '../../api/client';
import LoginPage from '../LoginPage';
import { QrCode, groupKey } from '../../components/QrCode';
import { OtpInput } from '../../components/OtpInput';
import { recordActivity, resetActivity } from '../../utils/sessionTimer';
import { markCodesPending, hasCodesPending } from '../../utils/adminMfa';
import { RETRY_AFTER_S } from './AdminTotpPage';

const URI = 'otpauth://totp/Eatlas:yonetici%40eatlastr.com?secret=JBSWY3DPEHPK3PXPJBSWY3DP&issuer=Eatlas';
const CODES = Array.from({ length: 10 }, (_, i) => `ABCD-EF${String(i).padStart(2, '0')}`);
const loc = () => screen.getByTestId('location').textContent;

function typeOtp(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(admin.getBadgeCounts).mockResolvedValue({ pendingRestaurants: 3, pendingReports: 1, pendingPlaceRequests: 2 });
  signOut();
  resetActivity();
  try { sessionStorage.clear(); localStorage.clear(); } catch {}
});
afterEach(() => vi.useRealTimers());

describe('Admin korumaları', () => {
  it('oturumsuz → /admin/giris?donus=<yol>', async () => {
    renderApp('/admin/onaylar');
    await waitFor(() => expect(loc()).toBe('/admin/giris?donus=%2Fadmin%2Fonaylar'));
    expect(screen.getByRole('heading', { name: 'Yönetici girişi' })).toBeInTheDocument();
  });

  it('restoran oturumu /admin → restoran paneline', async () => {
    signIn();
    renderApp('/admin/kullanicilar');
    await waitFor(() => expect(loc()).toBe('/'));
  });

  it('admin oturumu restoran sayfalarına → /admin', async () => {
    signInAdmin('none');
    renderApp('/rezervasyonlar');
    await waitFor(() => expect(loc()).toBe('/admin'));
    expect(await screen.findByText('Sistem Yöneticisi')).toBeInTheDocument();
  });

  it("mfa:'enroll' → kurulum, mfa:'required' → TOTP; kabuk ve menü görünmez", async () => {
    signInAdmin('enroll');
    const a = renderApp('/admin/loglar');
    await waitFor(() => expect(loc()).toBe('/admin/2fa-kurulum?donus=%2Fadmin%2Floglar'));
    expect(screen.queryByRole('navigation', { name: 'Yönetici paneli' })).toBeNull();
    a.unmount();
    signInAdmin('required');
    renderApp('/admin/loglar');
    await waitFor(() => expect(loc()).toBe('/admin/2fa?donus=%2Fadmin%2Floglar'));
    expect(screen.queryByText('Sistem Yöneticisi')).toBeNull();
  });

  it("mfa:'none' → admin kabuğu + menü grupları", async () => {
    signInAdmin('none');
    renderApp('/admin');
    const nav = await screen.findByRole('navigation', { name: 'Yönetici paneli' });
    for (const g of ['Genel', 'Yönetim', 'Sistem']) expect(within(nav).getByText(g)).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /Hesap güvenliği/ })).toBeInTheDocument();
    // Rozetler tek NO_TOUCH isteğinden (`badge-counts`).
    expect(await within(nav).findByLabelText('3 bekleyen')).toBeInTheDocument();
    expect(within(nav).getByLabelText('1 bekleyen')).toBeInTheDocument();
    expect(within(nav).getByLabelText('2 bekleyen')).toBeInTheDocument();
    expect(admin.getBadgeCounts).toHaveBeenCalledTimes(1);
  });

  it('restoran giriş sayfasında admin girişine bağlantı yok', () => {
    renderRoute(<LoginPage />, { path: '/giris', initial: '/giris' });
    for (const a of screen.getAllByRole('link')) expect(a.getAttribute('href') ?? '').not.toMatch(/admin/);
  });

  it('403 MFA_REQUIRED kancası 2FA ekranına götürür', async () => {
    signInAdmin('none');
    renderApp('/admin');
    await screen.findByText('Sistem Yöneticisi');
    act(() => useSessionStore.getState().setMfa('required'));
    await waitFor(() => expect(loc()).toBe('/admin/2fa'));
  });

  it('401 (oturum düştü) → admin girişine, girişten sonra kaldığı sayfa', async () => {
    signInAdmin('none');
    renderApp('/admin/yorumlar');
    await screen.findByText('Sistem Yöneticisi');
    act(() => useSessionStore.getState().clear('expired'));
    await waitFor(() => expect(loc()).toBe('/admin/giris?donus=%2Fadmin%2Fyorumlar'));
    expect(screen.getByText('Oturumunuz sona erdi.')).toBeInTheDocument();
  });
});

describe('Admin girişi → kurulum → kurtarma kodları', () => {
  it('tam akış: şifre → e-posta kodu → QR + anahtar → TOTP → kodlar → panel', async () => {
    vi.mocked(admin.loginAdminWeb).mockResolvedValue(adminSession('enroll'));
    vi.mocked(admin.startEnrollment).mockResolvedValue({ expiresInSeconds: 600 });
    vi.mocked(admin.confirmEnrollment).mockResolvedValue({ otpauthUri: URI, manualEntryKey: 'JBSW Y3DP EHPK 3PXP JBSW Y3DP' });
    vi.mocked(admin.activateEnrollment).mockResolvedValue({ recoveryCodes: CODES, otherSessionsRevoked: false, sessionRefreshed: true });
    renderApp('/admin/giris?donus=%2Fadmin%2Fkullanicilar');
    fireEvent.change(screen.getByLabelText('E-posta'), { target: { value: 'Yonetici@eatlastr.com' } });
    fireEvent.change(screen.getByLabelText('Şifre'), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Devam et' }));
    await waitFor(() => expect(loc()).toBe('/admin/2fa-kurulum?donus=%2Fadmin%2Fkullanicilar'));
    expect(admin.loginAdminWeb).toHaveBeenCalledWith('yonetici@eatlastr.com', 'secret123');

    fireEvent.click(screen.getByRole('button', { name: 'Kodu gönder' }));
    await screen.findByLabelText('E-posta kodu');
    expect(admin.startEnrollment).toHaveBeenCalledWith(undefined);
    typeOtp('E-posta kodu', '123456'); // 6. hanede otomatik gönderilir
    await screen.findByRole('img', { name: 'İki adımlı doğrulama QR kodu' });
    expect(admin.confirmEnrollment).toHaveBeenCalledWith('123456');
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP')).toBeInTheDocument();

    typeOtp('Uygulamadaki 6 haneli kod', '654321');
    await screen.findByRole('list', { name: 'Kurtarma kodları' });
    expect(admin.activateEnrollment).toHaveBeenCalledWith('654321');
    expect(screen.getAllByRole('listitem').filter((li) => /ABCD-EF/.test(li.textContent ?? ''))).toHaveLength(10);
    expect(hasCodesPending()).toBe(true);

    const go = screen.getByRole('button', { name: 'Panele geç' });
    expect(go).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Kurtarma kodlarımı güvenli bir yere kaydettim.'));
    fireEvent.click(go);
    await waitFor(() => expect(loc()).toBe('/admin/kullanicilar'));
    expect(hasCodesPending()).toBe(false);
    expect(screen.queryByText('ABCD-EF00')).toBeNull();
  });

  it('activate 200 + oturum yenilemesi başarısız → kodlar YİNE gösterilir, ayrı uyarı', async () => {
    signInAdmin('enroll');
    vi.mocked(admin.startEnrollment).mockResolvedValue({ expiresInSeconds: 600 });
    vi.mocked(admin.confirmEnrollment).mockResolvedValue({ otpauthUri: URI, manualEntryKey: 'JBSWY3DP' });
    vi.mocked(admin.activateEnrollment).mockResolvedValue({ recoveryCodes: CODES, otherSessionsRevoked: false, sessionRefreshed: false });
    renderApp('/admin/2fa-kurulum');
    fireEvent.click(await screen.findByRole('button', { name: 'Kodu gönder' }));
    await screen.findByLabelText('E-posta kodu');
    typeOtp('E-posta kodu', '123456');
    await screen.findByRole('img', { name: 'İki adımlı doğrulama QR kodu' });
    typeOtp('Uygulamadaki 6 haneli kod', '654321');
    expect(await screen.findByRole('list', { name: 'Kurtarma kodları' })).toBeInTheDocument();
    expect(screen.getByText('Oturum bilgisi yenilenemedi.')).toBeInTheDocument();
    expect(hasCodesPending()).toBe(true);
  });

  it('ilk kurulumda PASSWORD_INVALID/PASSWORD_REQUIRED görünür hata + oturum yenilenir; istek sürerken tekrar tıklanamaz', async () => {
    signInAdmin('enroll');
    let release: (v: unknown) => void = () => {};
    vi.mocked(admin.startEnrollment).mockImplementationOnce(() => new Promise((_r, rej) => { release = rej; }));
    vi.mocked(client.fetchSession).mockResolvedValue(adminSession('required'));
    renderApp('/admin/2fa-kurulum');
    const btn = await screen.findByRole('button', { name: 'Kodu gönder' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(admin.startEnrollment).toHaveBeenCalledTimes(1);
    await act(async () => { release(axiosError(400, { code: 'PASSWORD_REQUIRED' })); });
    await waitFor(() => expect(loc()).toBe('/admin/2fa'));
    expect(useToastStore.getState().items.some((t) => /zaten etkin/.test(t.message))).toBe(true);
  });

  it('kurulumda 5. hatalı deneme (401) → tek bildirim: "çok fazla hatalı deneme"', async () => {
    signInAdmin('enroll');
    vi.mocked(admin.startEnrollment).mockResolvedValue({ expiresInSeconds: 600 });
    vi.mocked(admin.confirmEnrollment).mockRejectedValueOnce(axiosError(401, { code: 'WEB_SESSION_INVALID' }));
    renderApp('/admin/2fa-kurulum');
    fireEvent.click(await screen.findByRole('button', { name: 'Kodu gönder' }));
    await screen.findByLabelText('E-posta kodu');
    typeOtp('E-posta kodu', '000000');
    await waitFor(() => expect(loc()).toMatch(/^\/admin\/giris/));
    expect(screen.getByText('Çok fazla hatalı doğrulama denemesi.')).toBeInTheDocument();
    expect(screen.queryByText('Oturumunuz sona erdi.')).toBeNull();
  });

  it('kodlar onaylanmadan sayfa yenilenirse kodlar gösterilmez, Hesap güvenliği önerilir', async () => {
    markCodesPending();
    signInAdmin('none'); // sunucu artık 2FA'yı doğrulanmış sayar
    renderApp('/admin/2fa-kurulum');
    expect(await screen.findByText(/yalnızca bir kez gösterilir/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Kurtarma kodları' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Hesap güvenliği/ }));
    await waitFor(() => expect(loc()).toBe('/admin/hesap-guvenligi'));
  });

  it('kayıt yokken doğrudan kurulum adresi (mfa none) → panel', async () => {
    signInAdmin('none');
    renderApp('/admin/2fa-kurulum');
    await waitFor(() => expect(loc()).toBe('/admin'));
  });

  it('e-posta kodu hatalıysa Türkçe hata; 503 sunucu mesajı', async () => {
    signInAdmin('enroll');
    vi.mocked(admin.startEnrollment).mockRejectedValueOnce(axiosError(503, { error: 'Kod gönderilemedi.', code: 'EMAIL_SEND_FAILED' }));
    renderApp('/admin/2fa-kurulum');
    fireEvent.click(await screen.findByRole('button', { name: 'Kodu gönder' }));
    expect(await screen.findByText('Kod gönderilemedi.')).toBeInTheDocument();
    vi.mocked(admin.startEnrollment).mockResolvedValueOnce({ expiresInSeconds: 600 });
    vi.mocked(admin.confirmEnrollment).mockRejectedValueOnce(axiosError(400, { code: 'EMAIL_CODE_INVALID' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kodu gönder' }));
    await screen.findByLabelText('E-posta kodu');
    typeOtp('E-posta kodu', '000000');
    expect(await screen.findByText('Kod hatalı. Lütfen tekrar deneyin.')).toBeInTheDocument();
  });

  it('409 MFA_ALREADY_ENABLED (başka sekmede kuruldu) → oturum yenilenip TOTP ekranına', async () => {
    signInAdmin('enroll');
    vi.mocked(admin.startEnrollment).mockRejectedValueOnce(axiosError(409, { code: 'MFA_ALREADY_ENABLED' }));
    vi.mocked(client.fetchSession).mockResolvedValueOnce(adminSession('required'));
    renderApp('/admin/2fa-kurulum');
    fireEvent.click(await screen.findByRole('button', { name: 'Kodu gönder' }));
    await waitFor(() => expect(loc()).toBe('/admin/2fa'));
  });

  it('429 EMAIL_THROTTLED kod gönderim sınırı (hesap kilidinden ayrı)', async () => {
    signInAdmin('enroll');
    vi.mocked(admin.startEnrollment).mockRejectedValueOnce(axiosError(429, { code: 'EMAIL_THROTTLED' }));
    renderApp('/admin/2fa-kurulum');
    fireEvent.click(await screen.findByRole('button', { name: 'Kodu gönder' }));
    expect(await screen.findByText('Çok fazla kod istendi. Lütfen bir süre sonra tekrar deneyin.')).toBeInTheDocument();
    expect(screen.queryByText(/15 dakika/)).toBeNull();
  });
});

describe('TOTP ve kurtarma kodu', () => {
  it('doğru kod → dönüş yolu', async () => {
    signInAdmin('required');
    vi.mocked(admin.verifyMfa).mockResolvedValue({ usedRecoveryCode: false, recoveryCodesRemaining: null, sessionRefreshed: true });
    renderApp('/admin/2fa?donus=%2Fadmin%2Floglar');
    typeOtp('Doğrulama kodu', '12 34-56');
    await waitFor(() => expect(loc()).toBe('/admin/loglar'));
    expect(admin.verifyMfa).toHaveBeenCalledWith({ code: '123456' });
  });

  it('yanlış kod → aria-live hata + kalan deneme + saat ipucu; 429 ACCOUNT_LOCKED → giriş ekranında kilit bildirimi', async () => {
    signInAdmin('required');
    vi.mocked(admin.verifyMfa).mockRejectedValueOnce(axiosError(400, { code: 'MFA_CODE_INVALID', attemptsRemaining: 3 }));
    renderApp('/admin/2fa');
    typeOtp('Doğrulama kodu', '111111');
    const msg = await screen.findByText('Kod hatalı. Lütfen tekrar deneyin. Kalan deneme hakkı: 3.');
    expect(msg.closest('[aria-live]')).toHaveAttribute('aria-live', 'assertive');
    expect(screen.getByText(/saatinin otomatik ayarlı/)).toBeInTheDocument();
    vi.mocked(admin.verifyMfa).mockRejectedValueOnce(axiosError(429, { code: 'ACCOUNT_LOCKED' }));
    typeOtp('Doğrulama kodu', '222222');
    await waitFor(() => expect(loc()).toMatch(/^\/admin\/giris/));
    expect(screen.getByText('Hesabınız geçici olarak kilitlendi.')).toBeInTheDocument();
  });

  it('kodsuz 429 → ekran süresiz kilitli kalmaz: geri sayım sonunda yeniden açılır', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signInAdmin('required');
    vi.mocked(admin.verifyMfa).mockRejectedValueOnce(axiosError(429, { error: 'Çok fazla istek' }));
    renderApp('/admin/2fa');
    typeOtp('Doğrulama kodu', '222222');
    const btn = await screen.findByRole('button', { name: /Tekrar dene \(\d+ sn\)/ });
    expect(btn).toBeDisabled();
    expect(screen.getByLabelText('Doğrulama kodu')).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync((RETRY_AFTER_S + 1) * 1000); });
    expect(screen.getByRole('button', { name: 'Doğrula' })).not.toBeDisabled();
    expect(screen.getByLabelText('Doğrulama kodu')).not.toBeDisabled();
    vi.useRealTimers();
  });

  it('5 hatalı deneme (401, oturum silindi) → baştan giriş mesajı', async () => {
    signInAdmin('required');
    vi.mocked(admin.verifyMfa).mockRejectedValueOnce(axiosError(401, { error: 'Çok fazla hatalı deneme yapıldı.', code: 'WEB_SESSION_INVALID' }));
    renderApp('/admin/2fa');
    typeOtp('Doğrulama kodu', '333333');
    await waitFor(() => expect(loc()).toMatch(/^\/admin\/giris/));
    expect(screen.getByText('Çok fazla hatalı doğrulama denemesi.')).toBeInTheDocument();
  });

  it('"Kurtarma kodu kullan" → kurtarma koduyla giriş, ≤3 kaldıysa kalıcı uyarı', async () => {
    signInAdmin('required');
    vi.mocked(admin.verifyMfa).mockResolvedValue({ usedRecoveryCode: true, recoveryCodesRemaining: 2, sessionRefreshed: true });
    vi.mocked(admin.getMfaSummary).mockResolvedValue({ enabled: true, enabledAt: null, recoveryCodesRemaining: 2 });
    renderApp('/admin/2fa');
    fireEvent.click(screen.getByRole('button', { name: 'Kurtarma kodu kullan' }));
    fireEvent.change(screen.getByLabelText('Kurtarma kodu'), { target: { value: ' abcd-ef01 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kurtarma koduyla gir' }));
    await waitFor(() => expect(loc()).toBe('/admin'));
    expect(admin.verifyMfa).toHaveBeenCalledWith({ recoveryCode: 'abcd-ef01' });
    expect(await screen.findByText('2 kurtarma kodunuz kaldı.')).toBeInTheDocument();
  });
});

describe('Hesap güvenliği', () => {
  it('kalan kod sayısı her zaman görünür (GET /admin/mfa); >3 normal, ≤3 uyarı vurgusu', async () => {
    signInAdmin('none');
    vi.mocked(admin.getMfaSummary).mockResolvedValue({ enabled: true, enabledAt: null, recoveryCodesRemaining: 9 });
    const a = renderApp('/admin/hesap-guvenligi');
    const ok = await screen.findByText('9 kurtarma kodu kaldı');
    expect(ok).toHaveClass('badge-success');
    expect(screen.queryByText(/kurtarma kodunuz kaldı\./)).toBeNull(); // kabuk bandı yok
    a.unmount();
    vi.mocked(admin.getMfaSummary).mockResolvedValue({ enabled: true, enabledAt: null, recoveryCodesRemaining: 2 });
    renderApp('/admin/hesap-guvenligi');
    expect(await screen.findByText('2 kurtarma kodu kaldı')).toHaveClass('badge-danger');
    expect(await screen.findByText('2 kurtarma kodunuz kaldı.')).toBeInTheDocument(); // kabukta kalıcı bant
  });

  it('kurtarma kodu yenileme TOTP ister ve kodları bir kez gösterir', async () => {
    signInAdmin('none');
    vi.mocked(admin.getMfaSummary).mockResolvedValue({ enabled: true, enabledAt: null, recoveryCodesRemaining: 1 });
    vi.mocked(admin.regenerateRecoveryCodes).mockResolvedValue({ recoveryCodes: CODES });
    renderApp('/admin/hesap-guvenligi');
    await screen.findByRole('heading', { name: 'Hesap güvenliği' });
    expect(await screen.findByText('1 kurtarma kodu kaldı')).toBeInTheDocument();
    typeOtp('Doğrulama kodu', '123456');
    await screen.findByRole('list', { name: 'Kurtarma kodları' });
    expect(admin.regenerateRecoveryCodes).toHaveBeenCalledWith('123456');
    fireEvent.click(screen.getByLabelText('Kurtarma kodlarımı güvenli bir yere kaydettim.'));
    fireEvent.click(screen.getByRole('button', { name: 'Tamam' }));
    expect(screen.queryByRole('list', { name: 'Kurtarma kodları' })).toBeNull();
    expect(screen.getByText('10 kurtarma kodu kaldı')).toBeInTheDocument();
  });

  it('yeniden kurulum şifre + e-posta kodu ister', async () => {
    signInAdmin('none');
    vi.mocked(admin.startEnrollment).mockResolvedValue({ expiresInSeconds: 600 });
    renderApp('/admin/hesap-guvenligi');
    fireEvent.click(await screen.findByRole('button', { name: 'Yeniden kur' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kodu gönder' }));
    expect(await screen.findByText('Şifrenizi girin.')).toBeInTheDocument();
    expect(admin.startEnrollment).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Şifre'), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kodu gönder' }));
    await screen.findByLabelText('E-posta kodu');
    expect(admin.startEnrollment).toHaveBeenCalledWith('secret123');
    vi.mocked(admin.confirmEnrollment).mockResolvedValue({ otpauthUri: URI, manualEntryKey: 'JBSWY3DPEHPK3PXP' });
    vi.mocked(admin.activateEnrollment).mockResolvedValue({ recoveryCodes: [], otherSessionsRevoked: true, sessionRefreshed: true });
    typeOtp('E-posta kodu', '123456');
    await screen.findByRole('img', { name: 'İki adımlı doğrulama QR kodu' });
    typeOtp('Uygulamadaki 6 haneli kod', '654321');
    expect(await screen.findByText(/Kurtarma kodlarınız değişmedi/)).toBeInTheDocument();
    expect(screen.getByText(/Diğer bütün web oturumlarınız kapatıldı/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Kurtarma kodları' })).toBeNull();
    expect(hasCodesPending()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Tamam' }));
    expect(await screen.findByRole('button', { name: 'Yeniden kur' })).toBeInTheDocument();
  });

  it('yeniden kurulumda yanlış şifre (400 PASSWORD_INVALID) alan hatası', async () => {
    signInAdmin('none');
    vi.mocked(admin.startEnrollment).mockRejectedValue(axiosError(400, { error: 'Şifre hatalı.', code: 'PASSWORD_INVALID' }));
    renderApp('/admin/hesap-guvenligi');
    fireEvent.click(await screen.findByRole('button', { name: 'Yeniden kur' }));
    fireEvent.change(screen.getByLabelText('Şifre'), { target: { value: 'yanlis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kodu gönder' }));
    expect(await screen.findByText('Şifre hatalı.')).toBeInTheDocument();
    expect(screen.getByLabelText('Şifre')).toHaveAttribute('aria-invalid', 'true');
  });

  it('tüm oturumlardan çık onay modalıyla çalışır', async () => {
    signInAdmin('none');
    renderApp('/admin/hesap-guvenligi');
    fireEvent.click(await screen.findByRole('button', { name: 'Tüm oturumlardan çık' }));
    expect(client.logoutAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Hepsinden çıkış yap' }));
    await waitFor(() => expect(loc()).toBe('/admin/giris'));
    expect(client.logoutAll).toHaveBeenCalledTimes(1);
  });
});

describe('Oturum süresi uyarısı', () => {
  it('bitişe 2 dk kala uyarı, "Oturumu uzat" uzatır; süre dolunca giriş', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t0 = new Date('2026-11-30T10:00:00Z').getTime();
    vi.setSystemTime(t0);
    recordActivity(t0);
    signInAdmin('none');
    vi.mocked(client.fetchSession).mockImplementation(async () => {
      recordActivity(); // gerçek istemcide yanıt yakalayıcısı yapar
      return adminSession('none');
    });
    renderApp('/admin');
    await screen.findByText('Sistem Yöneticisi');
    expect(screen.queryByText('Oturumunuz birazdan sona erecek.')).toBeNull();
    await act(async () => { vi.setSystemTime(t0 + 28.5 * 60_000); await vi.advanceTimersByTimeAsync(1100); });
    expect(screen.getByText('Oturumunuz birazdan sona erecek.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Oturumu uzat' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(client.fetchSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Oturumunuz birazdan sona erecek.')).toBeNull();
    await act(async () => { vi.setSystemTime(Date.now() + 31 * 60_000); await vi.advanceTimersByTimeAsync(1100); });
    await waitFor(() => expect(loc()).toMatch(/^\/admin\/giris/));
    expect(screen.getByText('Oturumunuz sona erdi.')).toBeInTheDocument();
  });
});

describe('QR ve OtpInput', () => {
  it('QR yerel çizilir: ağ isteği yok, data/http kaynağı yok', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const xhr = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const { container } = render(<QrCode value={URI} label="QR" />);
    expect(container.querySelector('svg path')?.getAttribute('d')?.length).toBeGreaterThan(100);
    expect(container.innerHTML).not.toMatch(/https?:|data:/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhr).not.toHaveBeenCalled();
  });
  it('elle anahtar 4’lü gruplar (sunucunun boşluklu/küçük harfli değeri de)', () => {
    expect(groupKey('JBSWY3DPEHPK3PX')).toBe('JBSW Y3DP EHPK 3PX');
    expect(groupKey('jbsw y3dp ehpk')).toBe('JBSW Y3DP EHPK');
  });
  it('OtpInput: yalnızca rakam, yapıştırma, 6. hanede bir kez tamamlanır', () => {
    const onComplete = vi.fn();
    function Wrap() {
      const [v, setV] = useStateShim('');
      return <OtpInput label="Kod" value={v} onChange={setV} onComplete={onComplete} />;
    }
    render(<Wrap />);
    const input = screen.getByLabelText('Kod');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    fireEvent.change(input, { target: { value: '12a3' } });
    expect(input).toHaveValue('123');
    fireEvent.paste(input, { clipboardData: { getData: () => ' 98 76-54 32' } });
    expect(input).toHaveValue('987654');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith('987654');
  });
});

