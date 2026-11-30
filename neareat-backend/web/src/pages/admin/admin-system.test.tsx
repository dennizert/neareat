// #552: metrikler, joblar, loglar + CSV.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axiosError, renderRoute } from '../../test/render';
import { signInAdmin } from '../../test/admin';
import { useToastStore } from '../../store/toastStore';
import type { AdminMetrics, AdminStats, UserLogRow } from '../../types/admin';

vi.mock('../../api/admin', async (orig) => {
  const real = await orig<typeof import('../../api/admin')>();
  return { ...real, getMetrics: vi.fn(), getStats: vi.fn(), getFunnelSummary: vi.fn(), runJob: vi.fn(), getLogs: vi.fn() };
});
vi.mock('../../utils/adminMfa', async (orig) => {
  const real = await orig<typeof import('../../utils/adminMfa')>();
  return { ...real, downloadTextFile: vi.fn() };
});

import * as admin from '../../api/admin';
import * as mfaUtils from '../../utils/adminMfa';
import MetricsPage from './MetricsPage';
import LogsPage from './LogsPage';
import { csvCell, toCsv, CSV_BOM } from '../../utils/csv';

const METRICS: AdminMetrics = {
  requests: { count: 1200, p50: 48, p95: 182, p99: 640, status: {}, errorRate: 0.004 },
  redis: { hits: 12840, misses: 1910, hitRate: 0.87 },
  eventLoopLagMs: { mean: 5, p95: 14 },
  external: { day: '2026-11-30', anthropic: { calls: 2304, costUsd: 18.2 }, google: { calls: 900, costUsd: 31.4 } },
  uptimeSec: 100,
  db: { activeConnections: 23 },
  alarms: [{ metric: 'googleDailyUsd', value: 31.4, threshold: 30 }],
};
const STATS: AdminStats = {
  totalUsers: 10482, totalRestaurants: 230, approvedRestaurants: 212, pendingRestaurants: 4, totalReviews: 18776, totalFavorites: 100,
  totalRecommendations: 50, activePremium: 7, newUsersToday: 64, newRestaurantsToday: 1, activeUsersToday: 2931, activeRestaurantsToday: 20,
};
const log = (i: number, p: Partial<UserLogRow> = {}): UserLogRow => ({ id: `l${i}`, userId: 'u', username: 'Ayşe', email: `a${i}@b.co`, page: 'Admin', action: `Olay ${i}`, details: null, ip: '1.2.3.4', createdAt: '2026-11-27T14:02:11Z', ...p });

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.setState({ items: [] });
  signInAdmin('none');
  vi.mocked(admin.getMetrics).mockResolvedValue(METRICS);
  vi.mocked(admin.getStats).mockResolvedValue(STATS);
  vi.mocked(admin.getFunnelSummary).mockResolvedValue({ sinceDays: 7, events: [{ name: 'paywall_shown', count: 12 }] });
});

describe('Metrikler', () => {
  it('üç bölüm, alarm bandı, "Aktif abonelik" etiketi; premium kelimesi yok', async () => {
    const { container } = renderRoute(<MetricsPage />, { path: '/admin', initial: '/admin' });
    expect(await screen.findByText('1 alarm aktif')).toBeInTheDocument();
    expect(screen.getByText(/Google günlük maliyeti: 31,40 \$ \/ eşik 30,00 \$/)).toBeInTheDocument();
    expect(screen.getByText('182 ms')).toBeInTheDocument();
    expect(await screen.findByText('Aktif abonelik')).toBeInTheDocument();
    expect(screen.getByText(/sunucu kopyasına aittir/)).toBeInTheDocument();
    expect(await screen.findByText('paywall_shown')).toBeInTheDocument();
    expect(container.textContent?.toLowerCase()).not.toContain('premium');
    expect(container.querySelector('[data-status="breach"]')).not.toBeNull();
  });

  it('alarm yoksa bant görünmez; bir bölüm hata verirse yalnızca o bölüm "Tekrar dene"', async () => {
    vi.mocked(admin.getMetrics).mockResolvedValue({ ...METRICS, alarms: [] });
    vi.mocked(admin.getStats).mockRejectedValueOnce(axiosError(500, { error: 'Sunucu hatası' }));
    renderRoute(<MetricsPage />, { path: '/admin', initial: '/admin' });
    expect(await screen.findByText('Sunucu hatası')).toBeInTheDocument();
    expect(screen.getByText('182 ms')).toBeInTheDocument();
    expect(screen.queryByText(/alarm aktif/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }));
    expect(await screen.findByText('Aktif abonelik')).toBeInTheDocument();
    expect(admin.getStats).toHaveBeenCalledTimes(2);
  });

  it('Yenile üç ucu yeniden çeker', async () => {
    renderRoute(<MetricsPage />, { path: '/admin', initial: '/admin' });
    await screen.findByText('Aktif abonelik');
    fireEvent.click(screen.getByRole('button', { name: 'Yenile' }));
    await waitFor(() => expect(admin.getMetrics).toHaveBeenCalledTimes(2));
    expect(admin.getStats).toHaveBeenCalledTimes(2);
    expect(admin.getFunnelSummary).toHaveBeenCalledTimes(2);
  });

  it('job onay modalı etkisini anlatır; başarıda sunucu mesajı toast', async () => {
    vi.mocked(admin.runJob).mockResolvedValue({ message: 'Bildirim temizliği tamamlandı.' });
    renderRoute(<MetricsPage />, { path: '/admin', initial: '/admin' });
    const row = (await screen.findByText('Bildirim temizliği')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Çalıştır' }));
    const dlg = screen.getByRole('dialog');
    expect(within(dlg).getByText(/Eski bildirimler kalıcı olarak silinir/)).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Çalıştır' }));
    await waitFor(() => expect(admin.runJob).toHaveBeenCalledWith('notification-cleanup'));
    await waitFor(() => expect(useToastStore.getState().items[0]?.message).toBe('Bildirim temizliği tamamlandı.'));
  });

  it('sezon sıfırlama ancak işlem adı birebir yazılınca; 500 detail toast', async () => {
    vi.mocked(admin.runJob).mockRejectedValue(axiosError(500, { error: 'Job çalışırken hata oluştu', detail: 'redis yok' }));
    renderRoute(<MetricsPage />, { path: '/admin', initial: '/admin' });
    const row = (await screen.findByText('Sezon sıfırlama')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Çalıştır' }));
    const dlg = screen.getByRole('dialog');
    expect(within(dlg).getByText(/geri alınamaz/)).toBeInTheDocument();
    const go = within(dlg).getByRole('button', { name: 'Çalıştır' });
    expect(go).toBeDisabled();
    fireEvent.change(within(dlg).getByLabelText(/yazın/), { target: { value: 'sezon sıfırlama' } });
    expect(go).toBeDisabled();
    fireEvent.change(within(dlg).getByLabelText(/yazın/), { target: { value: 'Sezon sıfırlama' } });
    expect(go).not.toBeDisabled();
    fireEvent.click(go);
    fireEvent.click(go);
    await waitFor(() => expect(useToastStore.getState().items[0]?.message).toBe('Job çalışırken hata oluştu — redis yok'));
    expect(admin.runJob).toHaveBeenCalledTimes(1);
  });
});

describe('Loglar', () => {
  it('filtreler URL’ye yazılır, daha fazla yükle, son sayfada gizlenir, CSV', async () => {
    vi.mocked(admin.getLogs).mockImplementation(async (_f, page = 1) => ({ logs: page === 1 ? [log(1), log(2)] : [log(3)], total: 3, page, limit: 50 }));
    renderRoute(<LogsPage />, { path: '/admin/loglar', initial: '/admin/loglar?email=a%40b.co' });
    expect(await screen.findByText('Olay 1')).toBeInTheDocument();
    expect(admin.getLogs).toHaveBeenLastCalledWith({ email: 'a@b.co' }, 1);
    expect(screen.getByLabelText('E-posta')).toHaveValue('a@b.co');
    expect(screen.queryByText('Seviye')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Daha fazla yükle' }));
    expect(await screen.findByText('Olay 3')).toBeInTheDocument();
    expect(admin.getLogs).toHaveBeenLastCalledWith({ email: 'a@b.co' }, 2);
    expect(screen.queryByRole('button', { name: 'Daha fazla yükle' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Başlangıç'), { target: { value: '2026-11-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filtrele' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/admin/loglar?email=a%40b.co&startDate=2026-11-01'));
    await waitFor(() => expect(admin.getLogs).toHaveBeenLastCalledWith({ email: 'a@b.co', startDate: '2026-11-01' }, 1));

    await screen.findByText('Olay 1');
    fireEvent.click(screen.getByRole('button', { name: 'Dışa aktar (CSV)' }));
    const [name, text] = vi.mocked(mfaUtils.downloadTextFile).mock.calls[0];
    expect(name).toMatch(/\.csv$/);
    expect(text.startsWith(CSV_BOM)).toBe(true);
    expect(text).toContain('Olay 1');
  });

  it('boş sonuç → boş durum', async () => {
    vi.mocked(admin.getLogs).mockResolvedValue({ logs: [], total: 0, page: 1, limit: 50 });
    renderRoute(<LogsPage />, { path: '/admin/loglar', initial: '/admin/loglar' });
    expect(await screen.findByText('Kayıt bulunamadı')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dışa aktar (CSV)' })).toBeDisabled();
  });
});

describe('CSV', () => {
  it('kaçırma: virgül, tırnak, yeni satır', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('x\ny')).toBe('"x\ny"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(5)).toBe('5');
  });
  it('formül enjeksiyonu etkisizleştirilir', () => {
    for (const v of ['=1+1', '+90', '-2', '@SUM(A1)']) expect(csvCell(v)).toBe(`'${v}`);
    expect(csvCell('=HYPERLINK("x","y")')).toBe(`"'=HYPERLINK(""x"",""y"")"`);
  });
  it('BOM + CRLF + Türkçe karakter', () => {
    const out = toCsv([{ a: 'Şikâyet ığüöç' }], [{ header: 'Başlık', value: (r) => r.a }]);
    expect(out).toBe(`${CSV_BOM}Başlık\r\nŞikâyet ığüöç\r\n`);
  });
});
