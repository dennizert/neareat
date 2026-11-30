// #555: yorum moderasyonu, yer talepleri, abonelik görünümü.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axiosError, renderRoute } from '../../test/render';
import { signInAdmin } from '../../test/admin';
import { useToastStore } from '../../store/toastStore';
import { useAdminCountsStore } from '../../store/adminCountsStore';
import type { AdminReview, PlaceRequestRow } from '../../types/admin';

vi.mock('../../api/admin', async (orig) => {
  const real = await orig<typeof import('../../api/admin')>();
  return {
    ...real, getRecentReviews: vi.fn(), deleteReview: vi.fn(), getPlaceRequests: vi.fn(), markPlaceRequestReviewed: vi.fn(),
    getSubscriptions: vi.fn(), getLastPlayNotification: vi.fn(),
  };
});

import * as admin from '../../api/admin';
import ReviewsModerationPage, { REVIEW_PREVIEW_CHARS } from './ReviewsModerationPage';
import PlaceRequestsPage from './PlaceRequestsPage';
import SubscriptionsPage, { EMPTY_SUBSCRIPTIONS } from './SubscriptionsPage';

const review = (p: Partial<AdminReview> = {}): AdminReview => ({
  id: 'rv1', placeId: 'ChIJ123', rating: 4, body: 'Güzel yer', createdAt: '2026-11-28T10:00:00Z',
  user: { id: 'u', displayName: 'Zeynep', email: 'z@o.com' }, reply: null, ...p,
});
const req = (p: Partial<PlaceRequestRow> = {}): PlaceRequestRow => ({
  id: 'pr1', placeId: 'p', placeName: 'Ege Meyhanesi', placeAddress: 'Beşiktaş', note: 'Ekleyin', status: 'PENDING', createdAt: '2026-11-28T10:00:00Z',
  user: { id: 'u', displayName: 'Elif', email: 'e@o.com' }, ...p,
});

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.setState({ items: [] });
  useAdminCountsStore.setState({ pendingApplications: 0, pendingReports: 0, pendingPlaceRequests: 2 });
  signInAdmin('none');
});

describe('Yorum moderasyonu', () => {
  it('metin düz metin (HTML yorumlanmaz), uzun metin "devamı", restoran yanıtı, başlık bilgisi', async () => {
    const long = 'a'.repeat(REVIEW_PREVIEW_CHARS + 50);
    vi.mocked(admin.getRecentReviews).mockResolvedValue([
      review({ body: '<script>window.__xss = 1</script><b>kalın</b>' }),
      review({ id: 'rv2', body: long, reply: { content: 'Teşekkürler!' } }),
    ]);
    const { container } = renderRoute(<ReviewsModerationPage />, { path: '/admin/yorumlar', initial: '/admin/yorumlar' });
    expect(await screen.findByText('<script>window.__xss = 1</script><b>kalın</b>')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
    expect(screen.getByText(/Son 50 yorum gösteriliyor/)).toBeInTheDocument();
    expect(screen.queryByText(long)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'devamı' }));
    expect(screen.getByText(long, { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Teşekkürler!')).toBeInTheDocument();
    expect(container.textContent?.toLowerCase()).not.toContain('premium');
  });

  it('silme: geri alınamaz uyarısı, başarıda satır kalkar; 404 → "zaten silinmiş" ve satır kalkar', async () => {
    vi.mocked(admin.getRecentReviews).mockResolvedValue([review(), review({ id: 'rv2', body: 'İkinci yorum' })]);
    vi.mocked(admin.deleteReview).mockResolvedValueOnce().mockRejectedValueOnce(axiosError(404, { error: 'Yorum bulunamadı' }));
    renderRoute(<ReviewsModerationPage />, { path: '/admin/yorumlar', initial: '/admin/yorumlar' });
    await screen.findByText('İkinci yorum');
    fireEvent.click(screen.getAllByRole('button', { name: 'Sil' })[0]);
    expect(within(screen.getByRole('dialog')).getByText(/geri alınamaz/)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sil' }));
    await waitFor(() => expect(screen.queryByText('Güzel yer')).toBeNull());
    expect(useToastStore.getState().items[0].message).toBe('Yorum silindi.');
    fireEvent.click(screen.getByRole('button', { name: 'Sil' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sil' }));
    await waitFor(() => expect(screen.queryByText('İkinci yorum')).toBeNull());
    expect(useToastStore.getState().items.at(-1)?.message).toBe('Yorum zaten silinmiş.');
  });
});

describe('Yer talepleri', () => {
  it('sekme ve sayfa URL’de; "İncelendi" sonrası Bekleyen’den kalkar; boş durum', async () => {
    vi.mocked(admin.getPlaceRequests).mockResolvedValue({ requests: [req()], total: 1, page: 1, pages: 1 });
    vi.mocked(admin.markPlaceRequestReviewed).mockResolvedValue();
    renderRoute(<PlaceRequestsPage />, { path: '/admin/yer-talepleri', initial: '/admin/yer-talepleri' });
    await screen.findByText('Ege Meyhanesi');
    expect(admin.getPlaceRequests).toHaveBeenLastCalledWith('PENDING', 1);
    fireEvent.click(screen.getByRole('button', { name: 'İncelendi' }));
    expect(await screen.findByText('Bekleyen talep yok')).toBeInTheDocument();
    expect(admin.markPlaceRequestReviewed).toHaveBeenCalledWith('pr1');
    expect(useAdminCountsStore.getState().pendingPlaceRequests).toBe(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Tümü' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('durum=ALL'));
    await waitFor(() => expect(admin.getPlaceRequests).toHaveBeenLastCalledWith('ALL', 1));
  });

  it('URL’deki sayfa parametresi kullanılır', async () => {
    vi.mocked(admin.getPlaceRequests).mockResolvedValue({ requests: [req({ status: 'REVIEWED' })], total: 25, page: 2, pages: 2 });
    renderRoute(<PlaceRequestsPage />, { path: '/admin/yer-talepleri', initial: '/admin/yer-talepleri?durum=REVIEWED&sayfa=2' });
    await screen.findByText('Ege Meyhanesi');
    expect(admin.getPlaceRequests).toHaveBeenLastCalledWith('REVIEWED', 2);
    expect(screen.getByText('21-25 / 25')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sonraki sayfa' })).toBeDisabled();
  });
});

describe('Abonelikler', () => {
  it('Türkçe durum/sağlayıcı, tr-TR tarih, Play teşhis satırı', async () => {
    vi.mocked(admin.getSubscriptions).mockResolvedValue({ total: 2, page: 1, items: [
      { id: 's1', restaurantId: 'r1', startedAt: '2026-11-15T00:00:00Z', restaurantName: 'Kebapçı', ownerEmail: 'a@b.co', provider: 'GOOGLE_PLAY', status: 'cancelled', expiresAt: '2026-12-15T00:00:00Z' },
      { id: 's2', restaurantId: 'r2', startedAt: null, restaurantName: 'Moda Kahve', ownerEmail: 'm@b.co', provider: 'INTERNAL', status: 'trial', expiresAt: '2026-12-01T00:00:00Z' },
    ] });
    vi.mocked(admin.getLastPlayNotification).mockResolvedValue({ at: '2026-11-29T08:00:00Z', type: 'subscription:2', packageName: 'com.eatlas.mobile', count: 7 });
    const { container } = renderRoute(<SubscriptionsPage />, { path: '/admin/abonelikler', initial: '/admin/abonelikler' });
    expect(await screen.findByText('İptal (dönem sonuna kadar)', { selector: '.badge' })).toBeInTheDocument();
    expect(screen.getByText('Deneme', { selector: '.badge' })).toBeInTheDocument();
    expect(screen.getByText('Google Play')).toBeInTheDocument();
    expect(screen.getByText('İç / deneme')).toBeInTheDocument();
    expect(screen.getByText('15 Ara 2026')).toBeInTheDocument();
    expect(screen.getByText('15 Kas 2026')).toBeInTheDocument();
    expect(await screen.findByText('subscription:2')).toBeInTheDocument();
    expect(container.textContent?.toLowerCase()).not.toContain('premium');
  });

  it('boş liste metni; Play kaydı yoksa "Kayıt yok"; durum filtresi URL’de', async () => {
    vi.mocked(admin.getSubscriptions).mockResolvedValue({ items: [], total: 0, page: 1 });
    vi.mocked(admin.getLastPlayNotification).mockResolvedValue(null);
    renderRoute(<SubscriptionsPage />, { path: '/admin/abonelikler', initial: '/admin/abonelikler' });
    expect(await screen.findByText(EMPTY_SUBSCRIPTIONS)).toBeInTheDocument();
    expect(await screen.findByText('Kayıt yok')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Durum'), { target: { value: 'active' } });
    await waitFor(() => expect(admin.getSubscriptions).toHaveBeenLastCalledWith({ status: 'active', page: 1 }));
    expect(screen.getByTestId('location')).toHaveTextContent('durum=active');
  });

  it('Play teşhis hatası sayfanın geri kalanını bozmaz', async () => {
    vi.mocked(admin.getSubscriptions).mockResolvedValue({ total: 1, page: 1, items: [{ id: 's', restaurantId: 'r', startedAt: null, restaurantName: 'Kebapçı', ownerEmail: null, provider: null, status: 'active', expiresAt: null }] });
    vi.mocked(admin.getLastPlayNotification).mockRejectedValue(axiosError(500, { error: 'Sunucu hatası' }));
    renderRoute(<SubscriptionsPage />, { path: '/admin/abonelikler', initial: '/admin/abonelikler' });
    expect(await screen.findByText('Kebapçı')).toBeInTheDocument();
    expect(await screen.findByText(/Sunucu hatası/)).toBeInTheDocument();
    expect(screen.getByText('Aktif', { selector: '.badge' })).toBeInTheDocument();
  });
});
