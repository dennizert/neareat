import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/AuthLayout';
import { DataTable } from '../../components/DataTable';
import { Button } from '../../components/Button';
import { EmptyState, ErrorState, SkeletonBlock, StatusBadge } from '../../components/Feedback';
import { Pager, pageParam } from '../../components/admin/Pager';
import { getLastPlayNotification, getSubscriptions, SUBSCRIPTION_PAGE_SIZE } from '../../api/admin';
import { useAsync } from '../../hooks/useAsync';
import { formatDateShort, formatDateTime } from '../../utils/format';
import { providerLabel, subscriptionStatus, SUBSCRIPTION_STATUS } from '../../utils/adminLabels';

export const EMPTY_SUBSCRIPTIONS = 'Henüz abonelik yok. Ödeme entegrasyonu sonrası burada görünecek.';

function PlayDiagnostic() {
  const last = useAsync(getLastPlayNotification, [], 'Son bildirim alınamadı.');
  return (
    <section className="card section" aria-labelledby="play-t">
      <div className="row-between">
        <h2 id="play-t" className="card-title">Son Google Play bildirimi</h2>
        <Button size="sm" variant="ghost" onClick={last.reload} loading={last.loading}>Yenile</Button>
      </div>
      {last.loading && last.data === null && !last.error ? (
        <p className="subtle" role="status">Yükleniyor…</p>
      ) : last.error ? (
        <p className="subtle" role="alert">{last.error} <button type="button" className="btn-link" onClick={last.reload}>Tekrar dene</button></p>
      ) : last.data ? (
        <dl className="summary" style={{ marginTop: 'var(--space-3)' }}>
          <dt>Zaman</dt><dd className="num">{formatDateTime(last.data.at)}</dd>
          <dt>Tür</dt><dd className="log">{last.data.type}</dd>
          <dt>Paket</dt><dd className="log">{last.data.packageName ?? '—'}</dd>
          <dt>Toplam bildirim</dt><dd className="num">{last.data.count}</dd>
        </dl>
      ) : (
        <p className="subtle">Kayıt yok</p>
      )}
    </section>
  );
}

/** `/panel/admin/abonelikler` (#555, #549 iskeleti; Faz 3'te iyzico alanlarıyla dolar). */
export default function SubscriptionsPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('durum') ?? '';
  const status = raw in SUBSCRIPTION_STATUS ? raw : '';
  const page = pageParam(params.get('sayfa'));
  const list = useAsync(() => getSubscriptions({ status: status || undefined, page }), [status, page], 'Abonelikler yüklenemedi.');

  function go(next: Record<string, string | null>) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) if (v) p.set(k, v); else p.delete(k);
    setParams(p, { replace: true });
  }

  const rows = list.data?.items ?? [];
  return (
    <>
      <PageHeader title="Abonelikler" description="Restoran abonelikleri. Ödeme ayrıntıları (iyzico) Faz 3'te eklenecek." />
      <div className="card section">
        <div className="field" style={{ margin: 0, maxWidth: 280 }}>
          <label className="label" htmlFor="abo-durum">Durum</label>
          <select className="select" id="abo-durum" value={status} onChange={(e) => go({ durum: e.target.value || null, sayfa: null })}>
            <option value="">Tümü</option>
            {Object.entries(SUBSCRIPTION_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
        </div>
      </div>
      {list.loading && !list.data ? <SkeletonBlock /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : rows.length === 0 ? (
        <div className="card"><EmptyState icon="card" title="Abonelik bulunamadı">{status ? 'Bu durumda abonelik yok.' : EMPTY_SUBSCRIPTIONS}</EmptyState></div>
      ) : (
        <>
          <div className="card card-flush">
            <DataTable caption="Abonelikler" rows={rows} rowKey={(r) => r.id} columns={[
              { key: 'name', header: 'Restoran', render: (r) => <><span className="cell-title">{r.restaurantName ?? '—'}</span><div className="subtle wrap-anywhere">{r.ownerEmail ?? '—'}</div></> },
              { key: 'provider', header: 'Sağlayıcı', render: (r) => providerLabel(r.provider) },
              { key: 'status', header: 'Durum', render: (r) => { const s = subscriptionStatus(r.status); return <StatusBadge tone={s.tone}>{s.label}</StatusBadge>; } },
              { key: 'start', header: 'Başlangıç', className: 'num', render: (r) => (r.startedAt ? formatDateShort(r.startedAt) : '—') },
              { key: 'exp', header: 'Bitiş', className: 'num', render: (r) => (r.expiresAt ? formatDateShort(r.expiresAt) : '—') },
            ]} />
          </div>
          {list.data && <Pager page={page} pageSize={SUBSCRIPTION_PAGE_SIZE} total={list.data.total} onPage={(p) => go({ sayfa: p > 1 ? String(p) : null })} />}
        </>
      )}
      <PlayDiagnostic />
    </>
  );
}
