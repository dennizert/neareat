// Faz 1 düzeltme turu: çıkış hatası, bootstrap hatası, e-posta doğrulama, ORIGIN_INVALID,
// koltuk alanı, logo aria-current, uzun zaman aşımı, görünürlük bazlı yoklama.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { axiosError, APPROVED, LocationProbe, renderRoute, RESTAURANT_USER, signIn, signOut } from '../test/render';
import { useSessionStore } from '../store/sessionStore';
import { useToastStore } from '../store/toastStore';
import type { Reservation } from '../types';

vi.mock('../api/client', async (orig) => {
  const real = await orig<typeof import('../api/client')>();
  return {
    ...real,
    fetchSession: vi.fn(), fetchRestaurantSummary: vi.fn(), logout: vi.fn(), logoutAll: vi.fn(),
    loginWithPassword: vi.fn(), verifyEmail: vi.fn(), resendVerification: vi.fn(),
  };
});
vi.mock('../services/reservations', () => ({ getRestaurantReservations: vi.fn().mockResolvedValue([]), getOccupancy: vi.fn(), updateReservationStatus: vi.fn(), markAttendance: vi.fn() }));
vi.mock('../services/notifications', () => ({ getUnreadCount: vi.fn().mockResolvedValue(0) }));
vi.mock('../components/GoogleSignInButton', () => ({ GoogleSignInButton: () => null }));

import * as client from '../api/client';
import * as notif from '../services/notifications';
import * as resSvc from '../services/reservations';
import { AppShell } from '../components/AppShell';
import { ReservationDialogs } from '../components/ReservationDialogs';
import { PublicOnly, RequireApproved, RequireSession, RequireVerifiedEmail } from '../routes/guards';
import ApplicationStatusPage from './ApplicationStatusPage';
import VerifyEmailPage from './VerifyEmailPage';
import LoginPage from './LoginPage';
import { useVisiblePolling } from '../hooks/useVisiblePolling';

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.setState({ items: [] });
  signOut();
});

function shell(initial = '/') {
  const router = createMemoryRouter([
    { path: '/giris', element: <LocationProbe /> },
    { path: '/', element: <AppShell><div>İÇERİK</div></AppShell> },
  ], { initialEntries: [initial] });
  return render(<RouterProvider router={router} />);
}

describe('1 — çıkış başarısızsa yerel oturum korunur', () => {
  it('çıkış 5xx → hata + Tekrar dene, oturum açık; tekrar başarılı → giriş', async () => {
    signIn();
    vi.mocked(client.logout).mockRejectedValueOnce(axiosError(502, {})).mockResolvedValueOnce();
    shell();
    fireEvent.click(screen.getByRole('button', { name: 'Çıkış' }));
    expect(await screen.findByText('Çıkış yapılamadı')).toBeInTheDocument();
    expect(useSessionStore.getState().status).toBe('authenticated');
    expect(screen.getByText('İÇERİK')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/giris'));
    expect(useSessionStore.getState().status).toBe('anonymous');
  });

  it('tüm cihazlardan çıkış başarısız → başarı mesajı YOK', async () => {
    signIn();
    vi.mocked(client.logoutAll).mockRejectedValue(axiosError(403, { code: 'CSRF_INVALID' }));
    shell();
    fireEvent.click(screen.getByRole('button', { name: 'Tüm cihazlardan çıkış' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hepsinden çıkış yap' }));
    expect(await screen.findByText('Tüm cihazlardan çıkış yapılamadı')).toBeInTheDocument();
    expect(useToastStore.getState().items.map((t) => t.message)).not.toContain('Tüm cihazlardaki web oturumlarınız kapatıldı.');
    expect(useSessionStore.getState().status).toBe('authenticated');
  });

  it('başvuru durumu ekranında çıkış hatası → Tekrar dene', async () => {
    signIn({ ...APPROVED, status: 'PENDING' });
    vi.mocked(client.logout).mockRejectedValue(Object.assign(new Error('net'), { isAxiosError: true }));
    renderRoute(<ApplicationStatusPage />, { path: '/basvuru-durumu', initial: '/basvuru-durumu' });
    fireEvent.click(screen.getByRole('button', { name: 'Çıkış yap' }));
    expect(await screen.findByText('Çıkış yapılamadı.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tekrar dene' })).toBeInTheDocument();
    expect(useSessionStore.getState().status).toBe('authenticated');
  });

  it('logo bağlantısı aria-current almaz, menü öğesi alır', () => {
    signIn();
    shell();
    expect(screen.getByRole('link', { name: 'Eatlas ana sayfa' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: 'Genel bakış' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('2 — bootstrap yalnızca 401\'i "oturum yok" sayar', () => {
  function guarded() {
    const router = createMemoryRouter([
      { path: '/giris', element: <PublicOnly><LocationProbe /></PublicOnly> },
      { path: '/', element: <RequireSession><div>PANEL</div></RequireSession> },
    ], { initialEntries: ['/'] });
    return render(<RouterProvider router={router} />);
  }

  it('429 → hata ekranı + Tekrar dene (girişe atmaz); tekrar başarılı → panel', async () => {
    useSessionStore.setState({ status: 'unknown' });
    vi.mocked(client.fetchSession).mockRejectedValueOnce(axiosError(429, { error: 'Çok fazla istek' }))
      .mockResolvedValueOnce({ user: RESTAURANT_USER, csrfToken: 'c', mfa: 'none' });
    vi.mocked(client.fetchRestaurantSummary).mockResolvedValue(APPROVED);
    guarded();
    await act(() => useSessionStore.getState().bootstrap());
    expect(useSessionStore.getState().status).toBe('error');
    expect(screen.getByText('Oturum bilgisi alınamadı')).toBeInTheDocument();
    expect(screen.queryByTestId('location')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }));
    expect(await screen.findByText('PANEL')).toBeInTheDocument();
  });

  it('5xx ve ağ hatası da hata durumudur; 401 anonim', async () => {
    vi.mocked(client.fetchSession).mockRejectedValueOnce(axiosError(502, {}));
    await useSessionStore.getState().bootstrap();
    expect(useSessionStore.getState().status).toBe('error');
    vi.mocked(client.fetchSession).mockRejectedValueOnce(Object.assign(new Error('net'), { isAxiosError: true }));
    await useSessionStore.getState().bootstrap();
    expect(useSessionStore.getState().status).toBe('error');
    vi.mocked(client.fetchSession).mockResolvedValueOnce(null);
    await useSessionStore.getState().bootstrap();
    expect(useSessionStore.getState().status).toBe('anonymous');
  });
});

describe('3 — e-posta doğrulama', () => {
  function panelTree(initial = '/') {
    const router = createMemoryRouter([
      { path: '/giris', element: <LocationProbe /> },
      { path: '/basvuru-durumu', element: <RequireSession><RequireVerifiedEmail><div>DURUM</div></RequireVerifiedEmail></RequireSession> },
      { path: '/', element: <RequireSession><RequireVerifiedEmail><RequireApproved><div>PANEL</div></RequireApproved></RequireVerifiedEmail></RequireSession> },
    ], { initialEntries: [initial] });
    return render(<RouterProvider router={router} />);
  }

  it('oturumda emailVerified:false → engelleyici ekran (adres, tekrar gönder, çıkış); restoran ucu çağrılmaz', async () => {
    vi.mocked(client.fetchSession).mockResolvedValue({ user: { ...RESTAURANT_USER, emailVerified: false }, csrfToken: 'c', mfa: 'none' });
    await useSessionStore.getState().bootstrap();
    expect(client.fetchRestaurantSummary).not.toHaveBeenCalled();
    panelTree();
    expect(screen.getByRole('heading', { name: 'E-posta adresini doğrula' })).toBeInTheDocument();
    expect(screen.getByText(RESTAURANT_USER.email)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Çıkış yap' })).toBeInTheDocument();
    expect(screen.queryByText('PANEL')).toBeNull();
  });

  it('tekrar gönder: başarı ve 429 kullanıcıya düzgün gösterilir', async () => {
    useSessionStore.setState({ status: 'authenticated', user: { ...RESTAURANT_USER, emailVerified: false }, restaurant: null });
    vi.mocked(client.resendVerification).mockResolvedValueOnce({ message: 'Doğrulama e-postası tekrar gönderildi' })
      .mockRejectedValueOnce(axiosError(429, { error: 'Çok fazla doğrulama e-postası talebi. Lütfen biraz sonra tekrar dene.' }));
    panelTree();
    fireEvent.click(screen.getByRole('button', { name: 'Doğrulama e-postasını tekrar gönder' }));
    expect(await screen.findByText('Doğrulama e-postası tekrar gönderildi')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Doğrulama e-postasını tekrar gönder' }));
    expect(await screen.findByText('Çok fazla doğrulama e-postası talebi. Lütfen biraz sonra tekrar dene.')).toBeInTheDocument();
  });

  it('herhangi bir istek 403 EMAIL_NOT_VERIFIED → ekran (markEmailUnverified)', () => {
    signIn();
    panelTree();
    expect(screen.getByText('PANEL')).toBeInTheDocument();
    act(() => useSessionStore.getState().markEmailUnverified());
    expect(screen.getByRole('heading', { name: 'E-posta adresini doğrula' })).toBeInTheDocument();
  });

  it('başvuru sonrası "Doğrulama e-postası gönderdik" bilgisi', () => {
    useSessionStore.setState({ status: 'authenticated', user: { ...RESTAURANT_USER, emailVerified: false }, restaurant: null, verificationJustSent: true });
    panelTree('/basvuru-durumu');
    expect(screen.getByText('Doğrulama e-postası gönderdik.')).toBeInTheDocument();
  });

  it('/eposta-dogrula: oturum varsa yeniden çekip panele geçer', async () => {
    vi.mocked(client.verifyEmail).mockResolvedValue({ message: 'E-posta başarıyla doğrulandı' });
    vi.mocked(client.fetchSession).mockResolvedValue({ user: { ...RESTAURANT_USER, emailVerified: true }, csrfToken: 'c', mfa: 'none' });
    vi.mocked(client.fetchRestaurantSummary).mockResolvedValue(APPROVED);
    renderRoute(<VerifyEmailPage />, { path: '/eposta-dogrula', initial: '/eposta-dogrula?token=t1' });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/));
    expect(client.verifyEmail).toHaveBeenCalledWith('t1');
    expect(useSessionStore.getState().user?.emailVerified).toBe(true);
  });

  it('/eposta-dogrula: oturum yoksa doğrular ve girişe "doğrulandı" bilgisiyle gider', async () => {
    vi.mocked(client.verifyEmail).mockResolvedValue({ message: 'ok' });
    vi.mocked(client.fetchSession).mockResolvedValue(null);
    renderRoute(<VerifyEmailPage />, { path: '/eposta-dogrula', initial: '/eposta-dogrula?token=t1' });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/giris'));
    expect(useSessionStore.getState().notice).toBe('emailVerified');
  });

  it('/eposta-dogrula: geçersiz/süresi dolmuş token → anlaşılır hata + yeni bağlantı yolu', async () => {
    vi.mocked(client.verifyEmail).mockRejectedValue(axiosError(400, { error: 'Geçersiz veya süresi dolmuş doğrulama bağlantısı' }));
    renderRoute(<VerifyEmailPage />, { path: '/eposta-dogrula', initial: '/eposta-dogrula?token=bad' });
    expect(await screen.findByText('Bağlantı geçersiz')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Giriş yapıp yeni bağlantı iste' })).toBeInTheDocument();
  });
});

describe('4 — 403 ORIGIN_INVALID girişte "yanlış rol" değil', () => {
  it('güvenlik doğrulaması mesajı', async () => {
    vi.mocked(client.loginWithPassword).mockRejectedValue(axiosError(403, { error: 'Güvenlik doğrulaması başarısız.', code: 'ORIGIN_INVALID' }));
    renderRoute(<LoginPage />, { path: '/giris', initial: '/giris' });
    fireEvent.change(screen.getByLabelText('E-posta'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Şifre'), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Giriş yap' }));
    expect(await screen.findByText('Güvenlik doğrulaması başarısız.')).toBeInTheDocument();
    expect(screen.queryByText('Bu panel restoran sahipleri içindir.')).toBeNull();
  });
});

describe('8 — küçükler', () => {
  it('onay modalı açıldığı ilk karede koltuk alanı dolu', () => {
    vi.mocked(resSvc.getOccupancy).mockReturnValue(new Promise(() => {}));
    const r = { id: 'r', guestCount: 6, date: '2026-11-28', time: '19:00', user: { displayName: 'A' } } as Reservation;
    const props = { onClose: vi.fn(), onDone: vi.fn(), onStale: vi.fn(), onSubscriptionRequired: vi.fn() };
    const { rerender } = render(<ReservationDialogs action={null} {...props} />);
    rerender(<ReservationDialogs action={{ kind: 'confirm', reservation: r }} {...props} />);
    expect(screen.getByLabelText('Rezerve koltuk')).toHaveValue(6);
  });

  it('başvuru ve rapor çağrıları 60 sn zaman aşımıyla gider', async () => {
    const post = vi.spyOn(client.api, 'post').mockResolvedValue({ data: {} });
    const get = vi.spyOn(client.api, 'get').mockResolvedValue({ data: {} });
    const ra = await import('../services/restaurantAccount');
    await ra.registerRestaurant({} as never);
    await ra.getWeeklyReport();
    expect(post.mock.calls[0][2]).toEqual({ timeout: 60000 });
    expect(get.mock.calls[0][1]).toEqual({ timeout: 60000 });
    post.mockRestore(); get.mockRestore();
  });
});

describe('9 — yoklama yalnızca sekme görünürken', () => {
  let state: DocumentVisibilityState = 'visible';
  beforeEach(() => {
    vi.useFakeTimers();
    state = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('gizliyken durur, görünür olunca hemen bir kez çağırıp devam eder', () => {
    const fn = vi.fn();
    renderHook(() => useVisiblePolling(fn, 60000));
    vi.advanceTimersByTime(60000);
    expect(fn).toHaveBeenCalledTimes(1);
    state = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(5 * 60000);
    expect(fn).toHaveBeenCalledTimes(1);
    state = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fn).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60000);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('AppShell okunmamış sayıyı gizli sekmede yoklamaz', () => {
    signIn();
    shell();
    const base = vi.mocked(notif.getUnreadCount).mock.calls.length;
    state = 'hidden';
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    act(() => { vi.advanceTimersByTime(3 * 60000); });
    expect(vi.mocked(notif.getUnreadCount).mock.calls.length).toBe(base);
  });
});
