import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/AuthLayout';
import { Tabs } from '../../components/Tabs';
import { DataTable } from '../../components/DataTable';
import { Button } from '../../components/Button';
import { EmptyState, ErrorState, SkeletonBlock, StatusBadge } from '../../components/Feedback';
import { Pager, pageParam } from '../../components/admin/Pager';
import { getPlaceRequests, markPlaceRequestReviewed } from '../../api/admin';
import { getErrorMessage } from '../../api/client';
import { useAsync } from '../../hooks/useAsync';
import { toast } from '../../store/toastStore';
import { useAdminCountsStore } from '../../store/adminCountsStore';
import { formatDateShort } from '../../utils/format';
import type { PlaceRequestStatus } from '../../types/admin';

type Tab = PlaceRequestStatus | 'ALL';
const TABS: { key: Tab; label: string }[] = [
  { key: 'PENDING', label: 'Bekleyen' },
  { key: 'REVIEWED', label: 'İncelenen' },
  { key: 'ALL', label: 'Tümü' },
];
/** `placeRequestController.listRequests` sabit 20'lik sayfa. */
const PAGE_SIZE = 20;

/** `/panel/admin/yer-talepleri` (#555; tasarım yok). */
export default function PlaceRequestsPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('durum');
  const tab: Tab = raw === 'REVIEWED' || raw === 'ALL' ? raw : 'PENDING';
  const page = pageParam(params.get('sayfa'));
  const list = useAsync(() => getPlaceRequests(tab, page), [tab, page], 'Yer talepleri yüklenemedi.');
  const [busyId, setBusyId] = useState<string | null>(null);
  const decrement = useAdminCountsStore((s) => s.decrement);
  const busyRef = useRef(false);

  function go(next: { durum?: Tab; sayfa?: number }) {
    const p = new URLSearchParams(params);
    if (next.durum) { if (next.durum === 'PENDING') p.delete('durum'); else p.set('durum', next.durum); p.delete('sayfa'); }
    if (next.sayfa) { if (next.sayfa > 1) p.set('sayfa', String(next.sayfa)); else p.delete('sayfa'); }
    setParams(p, { replace: !next.sayfa });
  }

  async function review(id: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyId(id);
    try {
      await markPlaceRequestReviewed(id);
      list.setData((prev) => {
        if (!prev) return prev;
        if (tab === 'PENDING') return { ...prev, requests: prev.requests.filter((r) => r.id !== id), total: Math.max(0, prev.total - 1) };
        return { ...prev, requests: prev.requests.map((r) => (r.id === id ? { ...r, status: 'REVIEWED' } : r)) };
      });
      decrement('pendingPlaceRequests');
      toast('Talep incelendi olarak işaretlendi.', 'success');
    } catch (err) {
      toast(getErrorMessage(err, 'İşlem yapılamadı.'), 'error');
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  }

  const rows = list.data?.requests ?? [];
  return (
    <>
      <PageHeader title="Yer talepleri" description="Kullanıcıların Eatlas'a eklenmesini istediği mekânlar." />
      <Tabs label="Talep durumu" items={TABS} value={tab} onChange={(k) => go({ durum: k })} />
      {list.loading && !list.data ? <SkeletonBlock /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : rows.length === 0 ? (
        <div className="card"><EmptyState icon="pin" title={tab === 'PENDING' ? 'Bekleyen talep yok' : 'Bu sekmede talep yok'} /></div>
      ) : (
        <>
          <div className="card card-flush">
            <DataTable caption="Yer talepleri" rows={rows} rowKey={(r) => r.id} columns={[
              { key: 'place', header: 'Mekân', render: (r) => <><span className="cell-title">{r.placeName}</span>{r.placeAddress && <div className="subtle">{r.placeAddress}</div>}</> },
              { key: 'count', header: 'Talep sayısı', className: 'num', render: (r) => {
                const n = r.requestCount ?? 1;
                return n > 1
                  ? <StatusBadge tone="info">{n} kullanıcı</StatusBadge>
                  : <span className="subtle">1 kullanıcı</span>;
              } },
              { key: 'user', header: 'Talep eden', className: 'wrap-anywhere', render: (r) => r.user ? `${r.user.displayName} (${r.user.email})` : '—' },
              { key: 'note', header: 'Not', className: 'wrap-anywhere', render: (r) => r.note || '—' },
              { key: 'date', header: 'Tarih', className: 'num', render: (r) => formatDateShort(r.createdAt) },
              { key: 'status', header: 'Durum', render: (r) => (r.status === 'REVIEWED' ? <StatusBadge tone="success">İncelendi</StatusBadge> : <StatusBadge tone="warning">Bekliyor</StatusBadge>) },
            ]} actions={(r) => (r.status === 'PENDING'
              ? <Button size="sm" variant="secondary" loading={busyId === r.id} disabled={!!busyId && busyId !== r.id} onClick={() => review(r.id)}>İncelendi</Button>
              : <span className="subtle">—</span>)} />
          </div>
          {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} pages={list.data.pages} onPage={(p) => go({ sayfa: p })} />}
        </>
      )}
    </>
  );
}
