// #553: restoran onayları + vergi levhası görüntüleme (JPG/PNG/PDF).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axiosError, renderRoute } from '../../test/render';
import { signInAdmin } from '../../test/admin';
import { useToastStore } from '../../store/toastStore';
import { useAdminCountsStore } from '../../store/adminCountsStore';
import type { AdminRestaurantDetail, AdminRestaurantRow } from '../../types/admin';

vi.mock('../../api/admin', async (orig) => {
  const real = await orig<typeof import('../../api/admin')>();
  return { ...real, getRestaurantApplications: vi.fn(), getRestaurantApplication: vi.fn(), approveRestaurant: vi.fn(), rejectRestaurant: vi.fn() };
});

import * as admin from '../../api/admin';
import ApprovalsPage, { CONFIRM_ARM_MS } from './ApprovalsPage';

const armed = () => new Promise((r) => setTimeout(r, CONFIRM_ARM_MS + 30));
import { TaxCertificateViewer } from '../../components/admin/TaxCertificateViewer';

const row = (p: Partial<AdminRestaurantRow> = {}): AdminRestaurantRow => ({
  id: 'r1', businessName: 'Kebapçı Dürüm Evi', ownerName: 'Ayşe Yılmaz', taxNumber: '1234567890', taxOffice: 'Kadıköy', phone: '05320000000',
  contactEmail: 'iletisim@kebapci.com', address: 'Moda Cd. 112', businessCategory: 'Restoran', placeId: 'p', placeName: 'Kebapçı', placeAddress: 'Moda',
  status: 'PENDING', rejectionReason: null, approvedAt: null, createdAt: '2026-11-27T10:00:00Z', user: { id: 'u', email: 'ayse@kebapci.com', displayName: 'Ayşe' }, ...p,
});
const detail = (p: Partial<AdminRestaurantDetail> = {}): AdminRestaurantDetail => ({ ...row(), hasTaxCertificate: true, taxCertificateType: 'application/pdf', ...p });

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.setState({ items: [] });
  useAdminCountsStore.setState({ pendingApplications: 2, pendingReports: 0 });
  signInAdmin('none');
  vi.mocked(admin.getRestaurantApplications).mockImplementation(async (status) => ({
    profiles: status === 'PENDING' ? [row(), row({ id: 'r2', businessName: 'Moda Kahve' })] : status === 'REJECTED' ? [row({ id: 'r3', status: 'REJECTED', businessName: 'Hızlı Burger', rejectionReason: 'Eksik belge' })] : [],
    total: status === 'PENDING' ? 2 : status === 'REJECTED' ? 1 : 0, page: 1, limit: 20,
  }));
  vi.mocked(admin.getRestaurantApplication).mockResolvedValue(detail());
});

async function openReview(name = 'Kebapçı Dürüm Evi') {
  const tr = (await screen.findByText(name)).closest('tr') as HTMLElement;
  fireEvent.click(within(tr).getByRole('button', { name: 'İncele' }));
  return screen.getByRole('dialog');
}

describe('Restoran onayları', () => {
  it('sekme URL’de; boş sekme boş durum', async () => {
    renderRoute(<ApprovalsPage />, { path: '/admin/onaylar', initial: '/admin/onaylar' });
    await screen.findByText('Moda Kahve');
    expect(admin.getRestaurantApplications).toHaveBeenLastCalledWith('PENDING', 1);
    fireEvent.click(screen.getByRole('tab', { name: 'Onaylı' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/admin/onaylar?durum=APPROVED'));
    expect(await screen.findByText('Bu sekmede başvuru yok')).toBeInTheDocument();
  });

  it('inceleme modalı alanları + PDF gömülü görüntüleyici (ham uç, data URL yok)', async () => {
    renderRoute(<ApprovalsPage />, { path: '/admin/onaylar', initial: '/admin/onaylar' });
    const dlg = await openReview();
    for (const t of ['Ayşe Yılmaz', '1234567890', 'Kadıköy', '05320000000', 'iletisim@kebapci.com', 'ayse@kebapci.com', 'Moda Cd. 112', 'Restoran']) {
      expect(within(dlg).getAllByText(t, { exact: false }).length).toBeGreaterThan(0);
    }
    const frame = await within(dlg).findByTitle(/vergi levhası \(PDF\)/);
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('src')).toBe('/api/admin/restaurants/r1/certificate/file');
    expect(dlg.innerHTML).not.toContain('data:');
    expect(within(dlg).getByRole('link', { name: 'İndir' })).toHaveAttribute('download');
    expect(within(dlg).getByRole('link', { name: 'Yeni sekmede aç' })).toHaveAttribute('target', '_blank');
  });

  it('#560: ilk "Onayla" yalnızca onay adımını açar (istek yok); düğmeler form göndermez', async () => {
    renderRoute(<ApprovalsPage />, { path: '/admin/onaylar', initial: '/admin/onaylar' });
    const dlg = await openReview();
    expect(dlg.querySelector('form')).toBeNull();
    const first = within(dlg).getByRole('button', { name: 'Onayla' });
    expect(first).toHaveAttribute('type', 'button');
    fireEvent.click(first);
    expect(admin.approveRestaurant).not.toHaveBeenCalled();
    expect(within(dlg).getByText(/30 günlük/)).toBeInTheDocument();
    const confirm = within(dlg).getByRole('button', { name: 'Onayı tamamla' });
    expect(confirm).not.toBe(first); // aynı DOM öğesi yeniden kullanılmıyor
    expect(confirm).toHaveAttribute('type', 'button');
    // Çift tıklamanın ikinci tıklaması / Enter tekrarı aynı yere düşse de onay adımı atlanmaz.
    fireEvent.click(confirm);
    fireEvent.keyDown(confirm, { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 50));
    expect(admin.approveRestaurant).not.toHaveBeenCalled();
    // "Geri" görünüm adımına döner, yine istek yok.
    fireEvent.click(within(dlg).getByRole('button', { name: 'Geri' }));
    expect(within(dlg).getByRole('button', { name: 'Onayla' })).toBeInTheDocument();
    expect(admin.approveRestaurant).not.toHaveBeenCalled();
  });

  it('onay: modal → istek bir kez, satır kalkar, toast, rozet azalır', async () => {
    vi.mocked(admin.approveRestaurant).mockImplementation(() => new Promise((r) => setTimeout(r, 10)));
    renderRoute(<ApprovalsPage />, { path: '/admin/onaylar', initial: '/admin/onaylar' });
    const dlg = await openReview();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Onayla' }));
    expect(within(dlg).getByText(/30 günlük/)).toBeInTheDocument();
    await armed();
    const btn = within(dlg).getByRole('button', { name: 'Onayı tamamla' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(screen.queryByText('Kebapçı Dürüm Evi')).toBeNull());
    expect(admin.approveRestaurant).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().items[0].message).toBe('Restoran onaylandı');
    expect(useAdminCountsStore.getState().pendingApplications).toBe(1);
  });

  it('red: neden boşsa düğme pasif + alan hatası; başarıda listeden kalkar', async () => {
    vi.mocked(admin.rejectRestaurant).mockResolvedValue();
    renderRoute(<ApprovalsPage />, { path: '/admin/onaylar', initial: '/admin/onaylar' });
    const dlg = await openReview();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Reddet' }));
    const reason = within(dlg).getByLabelText('Red nedeni');
    fireEvent.blur(reason);
    expect(within(dlg).getByText('Red nedeni zorunludur.')).toBeInTheDocument();
    expect(within(dlg).getByRole('button', { name: 'Reddet' })).toBeDisabled();
    fireEvent.change(reason, { target: { value: 'Levha okunmuyor' } });
    await armed();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Reddet' }));
    await waitFor(() => expect(admin.rejectRestaurant).toHaveBeenCalledWith('r1', 'Levha okunmuyor'));
    await waitFor(() => expect(screen.queryByText('Kebapçı Dürüm Evi')).toBeNull());
  });

  it('hata (404/500) → Türkçe toast, modal açık kalır', async () => {
    vi.mocked(admin.approveRestaurant).mockRejectedValue(axiosError(404, { error: 'Bulunamadı' }));
    renderRoute(<ApprovalsPage />, { path: '/admin/onaylar', initial: '/admin/onaylar' });
    const dlg = await openReview();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Onayla' }));
    await armed();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Onayı tamamla' }));
    await waitFor(() => expect(useToastStore.getState().items[0]?.message).toBe('Bulunamadı'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Kebapçı Dürüm Evi', { selector: 'span' })).toBeInTheDocument();
  });

  it('reddedilmiş başvuruda red nedeni görünür', async () => {
    vi.mocked(admin.getRestaurantApplication).mockResolvedValue(detail({ id: 'r3', status: 'REJECTED', rejectionReason: 'Eksik belge', hasTaxCertificate: false }));
    renderRoute(<ApprovalsPage />, { path: '/admin/onaylar', initial: '/admin/onaylar?durum=REJECTED' });
    const dlg = await openReview('Hızlı Burger');
    expect(await within(dlg).findByText('Vergi levhası yüklenmemiş.')).toBeInTheDocument();
    expect(within(dlg).getAllByText('Eksik belge').length).toBeGreaterThan(0);
    expect(within(dlg).queryByRole('button', { name: 'Onayla' })).toBeNull();
  });
});

describe('Levha görüntüleyici', () => {
  it('resim → <img> ham uç; yüklenemezse "görüntülenemiyor — indir"', () => {
    render(<TaxCertificateViewer restaurantId="x" hasCertificate type="image/png" name="Moda" />);
    const img = screen.getByRole('img', { name: 'Moda vergi levhası' });
    expect(img).toHaveAttribute('src', '/api/admin/restaurants/x/certificate/file');
    fireEvent.error(img);
    expect(screen.getByText('Levha görüntülenemiyor — indirin.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'İndir' })).toHaveAttribute('download', 'vergi-levhasi-moda.png');
  });
  it('tür tespit edilemediyse (eski kayıt) indir geri dönüşü', () => {
    render(<TaxCertificateViewer restaurantId="x" hasCertificate type={null} name="Ege Meyhanesi" />);
    expect(screen.getByText('Levha görüntülenemiyor — indirin.')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(document.querySelector('iframe')).toBeNull();
  });
});
