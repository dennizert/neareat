// Yer talepleri: her satırda mekânı öneren kullanıcı sayısı (requestCount).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderRoute } from '../../test/render';
import { signInAdmin } from '../../test/admin';
import { useAdminCountsStore } from '../../store/adminCountsStore';
import type { PlaceRequestRow } from '../../types/admin';

vi.mock('../../api/admin', async (orig) => {
  const real = await orig<typeof import('../../api/admin')>();
  return { ...real, getPlaceRequests: vi.fn(), markPlaceRequestReviewed: vi.fn() };
});

import * as admin from '../../api/admin';
import PlaceRequestsPage from './PlaceRequestsPage';

const row = (p: Partial<PlaceRequestRow> = {}): PlaceRequestRow => ({
  id: 'pr1', placeId: 'p1', placeName: 'Ege Meyhanesi', placeAddress: null, note: null, status: 'PENDING',
  createdAt: '2026-11-28T10:00:00Z', user: { id: 'u', displayName: 'Elif', email: 'e@o.com' }, ...p,
});

beforeEach(() => {
  vi.clearAllMocks();
  useAdminCountsStore.setState({ pendingApplications: 0, pendingReports: 0, pendingPlaceRequests: 2 });
  signInAdmin('none');
});

describe('Yer talepleri — talep sayısı', () => {
  it('"Talep sayısı" sütunu; birden çok kullanıcının önerdiği mekân vurgulu, tek öneri sade', async () => {
    vi.mocked(admin.getPlaceRequests).mockResolvedValue({
      requests: [
        row({ id: 'a', placeId: 'p1', placeName: 'Ege Meyhanesi', requestCount: 3 }),
        row({ id: 'b', placeId: 'p2', placeName: 'Köşe Kahve', requestCount: 1 }),
      ],
      total: 2, page: 1, pages: 1,
    });
    renderRoute(<PlaceRequestsPage />, { path: '/admin/yer-talepleri', initial: '/admin/yer-talepleri' });
    await screen.findByText('Ege Meyhanesi');
    expect(screen.getAllByText('Talep sayısı').length).toBeGreaterThan(0);
    const many = screen.getByText('3 kullanıcı');
    expect(many.className).toContain('badge-info');
    expect(screen.getByText('1 kullanıcı').className).not.toContain('badge');
  });

  it('eski yanıtta requestCount yoksa 1 kullanıcı gösterilir', async () => {
    vi.mocked(admin.getPlaceRequests).mockResolvedValue({ requests: [row()], total: 1, page: 1, pages: 1 });
    renderRoute(<PlaceRequestsPage />, { path: '/admin/yer-talepleri', initial: '/admin/yer-talepleri' });
    await screen.findByText('Ege Meyhanesi');
    expect(screen.getByText('1 kullanıcı')).toBeInTheDocument();
  });
});
