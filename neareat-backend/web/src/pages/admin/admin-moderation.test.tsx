// #554: kullanıcılar (askı) + şikâyetler.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axiosError, renderRoute } from '../../test/render';
import { ADMIN_USER, signInAdmin } from '../../test/admin';
import { useToastStore } from '../../store/toastStore';
import { useAdminCountsStore } from '../../store/adminCountsStore';
import type { AdminReport, AdminUserRow } from '../../types/admin';

vi.mock('../../api/admin', async (orig) => {
  const real = await orig<typeof import('../../api/admin')>();
  return { ...real, getUsers: vi.fn(), suspendUser: vi.fn(), unsuspendUser: vi.fn(), getReports: vi.fn(), handleReport: vi.fn() };
});

import * as admin from '../../api/admin';
import UsersPage, { SEARCH_DEBOUNCE_MS } from './UsersPage';
import ReportsPage from './ReportsPage';

const user = (p: Partial<AdminUserRow>): AdminUserRow => ({ id: 'u1', email: 'zeynep@ornek.com', displayName: 'Zeynep Arslan', role: 'USER', isSuspended: false, starCount: 160, createdAt: '2026-03-12T10:00:00Z', subscription: null, ...p });
const USERS = [user({}), user({ id: 'u2', displayName: 'Burak Çelik', email: 'burak@ornek.com', isSuspended: true, starCount: 60 })];
const report = (p: Partial<AdminReport> = {}): AdminReport => ({
  id: 'rp1', reason: 'Hakaret içerikli mesaj', status: 'PENDING', actionTaken: null, createdAt: '2026-11-28T10:00:00Z',
  reporter: { id: 'a', displayName: 'Elif Şahin', email: 'elif@ornek.com' },
  reported: { id: 'b', displayName: 'Burak Çelik', email: 'burak@ornek.com', isSuspended: false, role: 'USER' }, ...p,
});
const rowOf = (name: string) => screen.getAllByText(name).map((e) => e.closest('tr')).find(Boolean) as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.setState({ items: [] });
  useAdminCountsStore.setState({ pendingApplications: 0, pendingReports: 1 });
  signInAdmin('none');
  vi.mocked(admin.getUsers).mockResolvedValue({ users: USERS, total: 2, page: 1 });
});

describe('Kullanıcılar', () => {
  it('arama 300 ms sonra sunucuya gider ve URL’de tutulur; rol filtresi', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderRoute(<UsersPage />, { path: '/admin/kullanicilar', initial: '/admin/kullanicilar' });
    await screen.findByText('Zeynep Arslan');
    expect(admin.getUsers).toHaveBeenLastCalledWith({ search: undefined, role: 'USER', page: 1 });
    fireEvent.change(screen.getByLabelText('Ara'), { target: { value: 'zey' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 50); });
    expect(admin.getUsers).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await waitFor(() => expect(admin.getUsers).toHaveBeenLastCalledWith({ search: 'zey', role: 'USER', page: 1 }));
    expect(screen.getByTestId('location')).toHaveTextContent('q=zey');
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'RESTAURANT' } });
    await waitFor(() => expect(admin.getUsers).toHaveBeenLastCalledWith({ search: 'zey', role: 'RESTAURANT', page: 1 }));
    vi.useRealTimers();
  });

  it('seviye, durum; durum filtresi yalnızca bu sayfada (etiketli); boş durum', async () => {
    renderRoute(<UsersPage />, { path: '/admin/kullanicilar', initial: '/admin/kullanicilar' });
    await screen.findByText('Zeynep Arslan');
    expect(within(rowOf('Zeynep Arslan')).getByText('L4')).toBeInTheDocument();
    expect(within(rowOf('Burak Çelik')).getByText('Askıda')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Durum (bu sayfada)'), { target: { value: 'suspended' } });
    await waitFor(() => expect(screen.queryByText('Zeynep Arslan')).toBeNull());
    expect(screen.getByText('Burak Çelik')).toBeInTheDocument();
    expect(admin.getUsers).toHaveBeenCalledTimes(1);
    vi.mocked(admin.getUsers).mockResolvedValue({ users: [], total: 0, page: 1 });
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'ADMIN' } });
    expect(await screen.findByText('Kullanıcı bulunamadı')).toBeInTheDocument();
  });

  it('askıya alma modalı etkiyi anlatır; başarıda satır "Askıda", toast; çift istek yok', async () => {
    vi.mocked(admin.suspendUser).mockImplementation(() => new Promise((r) => setTimeout(() => r({ id: 'u1', isSuspended: true }), 10)));
    renderRoute(<UsersPage />, { path: '/admin/kullanicilar', initial: '/admin/kullanicilar' });
    await screen.findByText('Zeynep Arslan');
    fireEvent.click(within(rowOf('Zeynep Arslan')).getByRole('button', { name: 'Askıya al' }));
    const dlg = screen.getByRole('dialog');
    expect(within(dlg).getByText(/bütün web oturumları kapanır/)).toBeInTheDocument();
    const go = within(dlg).getByRole('button', { name: 'Askıya al' });
    fireEvent.click(go);
    fireEvent.click(go);
    await waitFor(() => expect(within(rowOf('Zeynep Arslan')).getByText('Askıda')).toBeInTheDocument());
    expect(admin.suspendUser).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().items[0].message).toBe('Zeynep Arslan askıya alındı.');
  });

  it('admin kendi satırında düğme görmez; 400 (son admin) mesajı toast', async () => {
    vi.mocked(admin.getUsers).mockResolvedValue({ users: [user({ id: ADMIN_USER.id, displayName: 'Ben', role: 'ADMIN' }), user({ id: 'a2', displayName: 'Diğer Admin', role: 'ADMIN' })], total: 2, page: 1 });
    vi.mocked(admin.suspendUser).mockRejectedValue(axiosError(400, { error: 'Son etkin admin askıya alınamaz.' }));
    renderRoute(<UsersPage />, { path: '/admin/kullanicilar', initial: '/admin/kullanicilar?rol=ADMIN' });
    await screen.findByText('Ben');
    expect(within(rowOf('Ben')).queryByRole('button')).toBeNull();
    fireEvent.click(within(rowOf('Diğer Admin')).getByRole('button', { name: 'Askıya al' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Askıya al' }));
    await waitFor(() => expect(useToastStore.getState().items[0]?.message).toBe('Son etkin admin askıya alınamaz.'));
  });

  it('#554: arama yazıldıktan sonraki 300 ms içinde seçilen rol kaybolmaz', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderRoute(<UsersPage />, { path: '/admin/kullanicilar', initial: '/admin/kullanicilar' });
    await screen.findByText('Zeynep Arslan');
    fireEvent.change(screen.getByLabelText('Ara'), { target: { value: 'qa' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'ADMIN' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 50); });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/admin/kullanicilar?rol=ADMIN&q=qa'));
    expect(screen.getByLabelText('Rol')).toHaveValue('ADMIN');
    await waitFor(() => expect(admin.getUsers).toHaveBeenLastCalledWith({ search: 'qa', role: 'ADMIN', page: 1 }));
    // Aramayı temizleyip hemen rol değiştirmek de rolü kaybettirmez.
    fireEvent.change(screen.getByLabelText('Ara'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'RESTAURANT' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 50); });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/admin/kullanicilar?rol=RESTAURANT'));
    expect(screen.getByTestId('location').textContent).not.toContain('q=');
    vi.useRealTimers();
  });

  it('rol "Tümü" → role=ALL ve URL’de', async () => {
    renderRoute(<UsersPage />, { path: '/admin/kullanicilar', initial: '/admin/kullanicilar' });
    await screen.findByText('Zeynep Arslan');
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'ALL' } });
    await waitFor(() => expect(admin.getUsers).toHaveBeenLastCalledWith({ search: undefined, role: 'ALL', page: 1 }));
    expect(screen.getByTestId('location')).toHaveTextContent('rol=ALL');
  });

  it('etkinleştirme', async () => {
    vi.mocked(admin.unsuspendUser).mockResolvedValue({ id: 'u2', isSuspended: false });
    renderRoute(<UsersPage />, { path: '/admin/kullanicilar', initial: '/admin/kullanicilar' });
    await screen.findByText('Burak Çelik');
    fireEvent.click(within(rowOf('Burak Çelik')).getByRole('button', { name: 'Etkinleştir' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Etkinleştir' }));
    await waitFor(() => expect(within(rowOf('Burak Çelik')).getByText('Aktif')).toBeInTheDocument());
  });
});

describe('Şikâyetler', () => {
  it('uyar: not sayaçlı (500), başarıda Bekleyen’den kalkar, rozet azalır', async () => {
    vi.mocked(admin.getReports).mockResolvedValue({ reports: [report()], total: 1, page: 1, limit: 20 });
    vi.mocked(admin.handleReport).mockResolvedValue({ message: 'Şikayet işlemi tamamlandı.' });
    renderRoute(<ReportsPage />, { path: '/admin/sikayetler', initial: '/admin/sikayetler' });
    await screen.findByText('Hakaret içerikli mesaj');
    expect(admin.getReports).toHaveBeenLastCalledWith('PENDING', 1);
    fireEvent.click(screen.getByRole('button', { name: 'İşle' }));
    const dlg = screen.getByRole('dialog');
    const note = within(dlg).getByLabelText(/İşlem notu/);
    expect(note).toHaveAttribute('maxLength', '500');
    fireEvent.change(note, { target: { value: 'x'.repeat(600) } });
    expect(within(dlg).getByText('500/500')).toBeInTheDocument();
    fireEvent.change(note, { target: { value: 'İlk uyarı' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Uyar' }));
    await waitFor(() => expect(admin.handleReport).toHaveBeenCalledWith('rp1', 'warn', 'İlk uyarı'));
    expect(await screen.findByText('Bekleyen şikâyet yok')).toBeInTheDocument();
    expect(useAdminCountsStore.getState().pendingReports).toBe(0);
  });

  it('"askıya al" ek onay ister', async () => {
    vi.mocked(admin.getReports).mockResolvedValue({ reports: [report()], total: 1, page: 1, limit: 20 });
    vi.mocked(admin.handleReport).mockResolvedValue({ message: 'ok' });
    renderRoute(<ReportsPage />, { path: '/admin/sikayetler', initial: '/admin/sikayetler' });
    fireEvent.click(await screen.findByRole('button', { name: 'İşle' }));
    const dlg = screen.getByRole('dialog');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Askıya al' }));
    expect(admin.handleReport).not.toHaveBeenCalled();
    expect(within(dlg).getByText(/bütün web oturumları kapanır/)).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Evet, askıya al' }));
    await waitFor(() => expect(admin.handleReport).toHaveBeenCalledWith('rp1', 'suspend', ''));
  });

  it('Tümü: çözülmüş şikâyet durum + işlemle görünür; yeniden işlemede uyarı; hata Türkçe', async () => {
    vi.mocked(admin.getReports).mockResolvedValue({ reports: [report({ status: 'RESOLVED', actionTaken: 'Burak Çelik kullanıcısına uyarı verildi.' })], total: 1, page: 1, limit: 20 });
    vi.mocked(admin.handleReport).mockRejectedValue(axiosError(404, { error: 'Şikayet bulunamadı.' }));
    renderRoute(<ReportsPage />, { path: '/admin/sikayetler', initial: '/admin/sikayetler?durum=ALL' });
    expect(await screen.findByText('Çözüldü')).toBeInTheDocument();
    expect(screen.getByText('Burak Çelik kullanıcısına uyarı verildi.')).toBeInTheDocument();
    expect(admin.getReports).toHaveBeenLastCalledWith('ALL', 1);
    fireEvent.click(screen.getByRole('button', { name: 'İşle' }));
    const dlg = screen.getByRole('dialog');
    expect(within(dlg).getByText('Bu şikâyet daha önce işlendi.')).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Geçersiz say' }));
    await waitFor(() => expect(useToastStore.getState().items[0]?.message).toBe('Şikayet bulunamadı.'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
