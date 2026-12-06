import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/AuthLayout';
import { Tabs } from '../../components/Tabs';
import { DataTable } from '../../components/DataTable';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { EmptyState, ErrorState, SkeletonBlock, StatusBadge } from '../../components/Feedback';
import { Pager, pageParam } from '../../components/admin/Pager';
import { TaxCertificateViewer } from '../../components/admin/TaxCertificateViewer';
import {
  approveRestaurant, getRestaurantApplication, getRestaurantApplications, rejectRestaurant, RESTAURANT_PAGE_SIZE,
} from '../../api/admin';
import { getErrorMessage } from '../../api/client';
import { useAsync } from '../../hooks/useAsync';
import { useAdminCountsStore } from '../../store/adminCountsStore';
import { toast } from '../../store/toastStore';
import { formatDateShort, formatDateTime } from '../../utils/format';
import type { ApprovalStatus } from '../../types';
import type { AdminRestaurantRow } from '../../types/admin';

const TABS: { key: ApprovalStatus; label: string }[] = [
  { key: 'PENDING', label: 'Bekleyen' },
  { key: 'APPROVED', label: 'Onaylı' },
  { key: 'REJECTED', label: 'Reddedilen' },
];
const STATUS_BADGE: Record<ApprovalStatus, { label: string; tone: 'warning' | 'success' | 'danger' }> = {
  PENDING: { label: 'Bekliyor', tone: 'warning' },
  APPROVED: { label: 'Onaylı', tone: 'success' },
  REJECTED: { label: 'Reddedildi', tone: 'danger' },
};
const isStatus = (v: string | null): v is ApprovalStatus => v === 'PENDING' || v === 'APPROVED' || v === 'REJECTED';

type Mode = 'view' | 'approve' | 'reject';
/**
 * #560: onay adımına geçtikten sonra bu süre dolmadan gelen "Onayla" yok sayılır. Çift tıklamanın
 * ikinci tıklaması (ya da basılı tutulan Enter'ın tekrarı) aynı yere çizilen onay düğmesine
 * düşüp onay adımını atlamasın.
 */
export const CONFIRM_ARM_MS = 400;

function ReviewDialog({ row, onClose, onDone }: { row: AdminRestaurantRow; onClose: () => void; onDone: (id: string, next: ApprovalStatus) => void }) {
  const detail = useAsync(() => getRestaurantApplication(row.id), [row.id], 'Başvuru ayrıntısı yüklenemedi.');
  const [mode, setMode] = useState<Mode>('view');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const armedAt = useRef(0);
  const d = detail.data ?? row;

  function enter(next: Mode) {
    armedAt.current = Date.now();
    setMode(next);
  }
  const reasonError = touched && !reason.trim() ? 'Red nedeni zorunludur.' : null;

  async function submit() {
    if (busyRef.current || mode === 'view') return;
    if (Date.now() - armedAt.current < CONFIRM_ARM_MS) return;
    if (mode === 'reject' && !reason.trim()) { setTouched(true); return; }
    busyRef.current = true;
    setBusy(true);
    try {
      if (mode === 'approve') {
        await approveRestaurant(row.id);
        toast('Restoran onaylandı', 'success');
        onDone(row.id, 'APPROVED');
      } else if (mode === 'reject') {
        await rejectRestaurant(row.id, reason.trim());
        toast('Başvuru reddedildi', 'success');
        onDone(row.id, 'REJECTED');
      }
    } catch (err) {
      toast(getErrorMessage(err, 'İşlem yapılamadı.'), 'error'); // modal açık kalır
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  // #560: modal bir <form> DEĞİL ve bütün düğmeler sabit `type="button"`; görünüm ve onay
  // adımlarının düğmeleri ayrı `key`'lerle ayrı DOM öğeleri olarak çizilir (React aynı <button>'u
  // yeniden kullanıp tıklama sırasında türünü `submit`'e çeviremez). İstek yalnızca onay
  // adımındaki düğmenin kendi onClick'inden gider.
  const footer = mode === 'view' ? (
    row.status === 'PENDING' ? (
      <>
        <Button key="view-reject" type="button" variant="danger" onClick={() => enter('reject')}>Reddet</Button>
        <Button key="view-approve" type="button" variant="success" onClick={() => enter('approve')}>Onayla</Button>
      </>
    ) : <Button key="view-close" type="button" variant="secondary" onClick={onClose}>Kapat</Button>
  ) : (
    <>
      <Button key="step-back" type="button" variant="secondary" disabled={busy} onClick={() => { setMode('view'); setTouched(false); }}>Geri</Button>
      {mode === 'approve'
        ? <Button key="step-approve" type="button" variant="success" loading={busy} onClick={submit}>Onayı tamamla</Button>
        : <Button key="step-reject" type="button" variant="danger" loading={busy} disabled={!reason.trim()} onClick={submit}>Reddet</Button>}
    </>
  );

  return (
    <Dialog open title={row.businessName} onClose={() => { if (!busyRef.current) onClose(); }} footer={footer}>
      {mode === 'approve' ? (
        <p><strong>{row.businessName}</strong> onaylanacak. Restoran panele erişir ve 1 aylık (30 günlük) deneme otomatik başlar.</p>
      ) : mode === 'reject' ? (
        <div className="field">
          <label className="label" htmlFor="red-nedeni">Red nedeni</label>
          <textarea
            id="red-nedeni"
            className="textarea"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onBlur={() => setTouched(true)}
            aria-invalid={reasonError ? 'true' : undefined}
            aria-describedby={reasonError ? 'red-nedeni-err' : 'red-nedeni-hint'}
            autoFocus
          />
          {reasonError && <span className="error-text" id="red-nedeni-err" role="alert">{reasonError}</span>}
          <span className="hint" id="red-nedeni-hint">Başvuru sahibine gösterilir.</span>
        </div>
      ) : (
        <div className="stack">
          {detail.error && <p className="error-text" role="alert">{detail.error}</p>}
          <dl className="summary">
            <dt>Yetkili</dt><dd>{d.ownerName}</dd>
            <dt>Vergi no</dt><dd className="num">{d.taxNumber}</dd>
            <dt>Vergi dairesi</dt><dd>{d.taxOffice}</dd>
            <dt>Telefon</dt><dd className="num">{d.phone}</dd>
            <dt>İletişim e-postası</dt><dd>{d.contactEmail}</dd>
            <dt>Hesap e-postası</dt><dd>{d.user?.email ?? '—'}</dd>
            <dt>Adres</dt><dd>{d.address}</dd>
            <dt>Kategori</dt><dd>{d.businessCategory}</dd>
            <dt>Google eşleşmesi</dt><dd>{d.placeName ? `${d.placeName}${d.placeAddress ? ` · ${d.placeAddress}` : ''}` : 'Seçilmedi'}</dd>
            <dt>Başvuru</dt><dd>{formatDateTime(d.createdAt)}</dd>
            {d.status === 'REJECTED' && <><dt>Red nedeni</dt><dd>{d.rejectionReason ?? '—'}</dd></>}
          </dl>
          <div>
            <div className="label" style={{ marginBottom: 'var(--space-2)' }}>Vergi levhası</div>
            {detail.loading && !detail.data ? <SkeletonBlock rows={2} label="Levha bilgisi yükleniyor…" /> : detail.data ? (
              <TaxCertificateViewer restaurantId={row.id} hasCertificate={!!detail.data.hasTaxCertificate} type={detail.data.taxCertificateType} name={row.businessName} />
            ) : <p className="subtle">Levha bilgisi alınamadı.</p>}
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** `/panel/admin/onaylar` (#553, tasarım `admin-onaylar.html`). */
export default function ApprovalsPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('durum');
  const status: ApprovalStatus = isStatus(raw) ? raw : 'PENDING';
  const page = pageParam(params.get('sayfa'));
  const list = useAsync(() => getRestaurantApplications(status, page), [status, page], 'Başvurular yüklenemedi.');
  const pending = useAdminCountsStore((s) => s.pendingApplications);
  const setPendingCount = useAdminCountsStore((s) => s.setPendingApplications);
  const decrement = useAdminCountsStore((s) => s.decrement);
  const [open, setOpen] = useState<AdminRestaurantRow | null>(null);

  const pendingTotal = status === 'PENDING' ? list.data?.total : undefined;
  useEffect(() => { if (pendingTotal != null) setPendingCount(pendingTotal); }, [pendingTotal, setPendingCount]);

  function go(next: { durum?: ApprovalStatus; sayfa?: number }) {
    const p = new URLSearchParams(params);
    if (next.durum) { p.set('durum', next.durum); p.delete('sayfa'); }
    if (next.sayfa) { if (next.sayfa > 1) p.set('sayfa', String(next.sayfa)); else p.delete('sayfa'); }
    setParams(p, { replace: !next.sayfa });
  }

  function onDone(id: string, next: ApprovalStatus) {
    setOpen(null);
    if (status === 'PENDING') decrement('pendingApplications');
    if (next !== status) {
      list.setData((prev) => (prev ? { ...prev, profiles: prev.profiles.filter((r) => r.id !== id), total: Math.max(0, prev.total - 1) } : prev));
    }
  }

  const rows = list.data?.profiles ?? [];
  return (
    <>
      <PageHeader title="Restoran onayları" description="Onaylanan restoranda 1 aylık (30 günlük) deneme otomatik başlar." />
      <Tabs label="Başvuru durumu" items={TABS.map((t) => ({ ...t, count: t.key === 'PENDING' ? pending : null }))} value={status} onChange={(k) => go({ durum: k })} />
      {list.loading && !list.data ? <SkeletonBlock /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : rows.length === 0 ? (
        <div className="card"><EmptyState icon="store" title={status === 'PENDING' ? 'Bekleyen başvuru yok' : 'Bu sekmede başvuru yok'}>Yeni başvurular geldiğinde burada görünür.</EmptyState></div>
      ) : (
        <>
          <div className="card card-flush">
            <DataTable caption="Restoran başvuruları" rows={rows} rowKey={(r) => r.id} columns={[
              { key: 'name', header: 'İşletme', render: (r) => <><span className="cell-title">{r.businessName}</span><div className="subtle">{r.ownerName}</div></> },
              { key: 'tax', header: 'Vergi no', className: 'num', render: (r) => r.taxNumber },
              { key: 'cat', header: 'Kategori', render: (r) => r.businessCategory },
              { key: 'date', header: 'Başvuru', className: 'num', render: (r) => formatDateShort(r.createdAt) },
              { key: 'status', header: 'Durum', render: (r) => <StatusBadge tone={STATUS_BADGE[r.status].tone}>{STATUS_BADGE[r.status].label}</StatusBadge> },
            ]} actions={(r) => <Button size="sm" variant="secondary" onClick={() => setOpen(r)}>İncele</Button>} />
          </div>
          <Pager page={page} pageSize={RESTAURANT_PAGE_SIZE} total={list.data?.total ?? 0} onPage={(p) => go({ sayfa: p })} />
        </>
      )}
      {open && <ReviewDialog row={open} onClose={() => setOpen(null)} onDone={onDone} />}
    </>
  );
}
