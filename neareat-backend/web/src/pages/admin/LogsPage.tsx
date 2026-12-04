import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/AuthLayout';
import { EmptyState, ErrorState, SkeletonBlock } from '../../components/Feedback';
import { Button } from '../../components/Button';
import { DataTable } from '../../components/DataTable';
import { getLogs } from '../../api/admin';
import { getErrorMessage } from '../../api/client';
import { downloadTextFile } from '../../utils/adminMfa';
import { toCsv } from '../../utils/csv';
import { formatDateTime } from '../../utils/format';
import type { LogFilters, UserLogRow } from '../../types/admin';

const FILTER_KEYS = ['email', 'startDate', 'endDate', 'startTime', 'endTime'] as const;

export function filtersFromParams(p: URLSearchParams): LogFilters {
  const f: LogFilters = {};
  for (const k of FILTER_KEYS) {
    const v = p.get(k);
    if (v) f[k] = v;
  }
  return f;
}

export const LOG_CSV_COLUMNS = [
  { header: 'Zaman', value: (r: UserLogRow) => r.createdAt },
  { header: 'İşlem', value: (r: UserLogRow) => r.action },
  { header: 'Sayfa', value: (r: UserLogRow) => r.page },
  { header: 'Kullanıcı', value: (r: UserLogRow) => r.username },
  { header: 'E-posta', value: (r: UserLogRow) => r.email },
  { header: 'IP', value: (r: UserLogRow) => r.ip },
  { header: 'Ayrıntı', value: (r: UserLogRow) => r.details },
];

/**
 * `/panel/admin/loglar` (#552, tasarım `admin-loglar.html`). Kaynak `UserLog`; tasarımdaki
 * "seviye" ve "istek kimliği" sütunlarının verisi yok → gösterilmez (FAZ2-ANALIZ §9).
 */
export default function LogsPage() {
  const [params, setParams] = useSearchParams();
  // Filtrelerin kaynağı URL (yenilemede korunur); değişince ilk sayfa yeniden yüklenir.
  const key = JSON.stringify(filtersFromParams(params));
  const [draft, setDraft] = useState<LogFilters>(() => filtersFromParams(params));
  const [rows, setRows] = useState<UserLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const r = await getLogs(JSON.parse(key) as LogFilters, 1);
      if (id !== seq.current) return;
      setRows(r.logs);
      setTotal(r.total);
      setPage(1);
    } catch (err) {
      if (id === seq.current) setError(getErrorMessage(err, 'Loglar yüklenemedi.'));
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [key]);

  useEffect(() => { load(); }, [load]);

  async function loadMore() {
    if (more) return;
    setMore(true);
    try {
      const r = await getLogs(JSON.parse(key) as LogFilters, page + 1);
      setRows((prev) => [...prev, ...r.logs.filter((l) => !prev.some((p) => p.id === l.id))]);
      setTotal(r.total);
      setPage(page + 1);
    } catch (err) {
      setError(getErrorMessage(err, 'Loglar yüklenemedi.'));
    } finally {
      setMore(false);
    }
  }

  function apply(e: FormEvent) {
    e.preventDefault();
    const p = new URLSearchParams();
    for (const k of FILTER_KEYS) {
      const v = draft[k]?.trim();
      if (v) p.set(k, v);
    }
    setParams(p, { replace: true });
  }

  function clearFilters() {
    setDraft({});
    setParams(new URLSearchParams(), { replace: true });
  }

  function exportCsv() {
    downloadTextFile(`eatlas-loglar-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows, LOG_CSV_COLUMNS), 'text/csv;charset=utf-8');
  }

  const set = (k: keyof LogFilters) => (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [k]: e.target.value }));
  const hasMore = rows.length < total;

  return (
    <>
      <PageHeader
        title="Loglar"
        description="Kullanıcı ve yönetici işlem kayıtları."
        action={<Button variant="secondary" onClick={exportCsv} disabled={rows.length === 0}>Dışa aktar (CSV)</Button>}
      />
      <form className="card section" onSubmit={apply} aria-label="Log filtreleri">
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,160px),1fr))' }}>
          <div className="field" style={{ margin: 0 }}><label className="label" htmlFor="lq">E-posta</label><input className="input" id="lq" type="search" value={draft.email ?? ''} onChange={set('email')} placeholder="E-posta ara" /></div>
          <div className="field" style={{ margin: 0 }}><label className="label" htmlFor="l1">Başlangıç</label><input className="input" id="l1" type="date" value={draft.startDate ?? ''} onChange={set('startDate')} /></div>
          <div className="field" style={{ margin: 0 }}><label className="label" htmlFor="l1t">Başlangıç saati</label><input className="input" id="l1t" type="time" value={draft.startTime ?? ''} onChange={set('startTime')} /></div>
          <div className="field" style={{ margin: 0 }}><label className="label" htmlFor="l2">Bitiş</label><input className="input" id="l2" type="date" value={draft.endDate ?? ''} onChange={set('endDate')} /></div>
          <div className="field" style={{ margin: 0 }}><label className="label" htmlFor="l2t">Bitiş saati</label><input className="input" id="l2t" type="time" value={draft.endTime ?? ''} onChange={set('endTime')} /></div>
        </div>
        <div className="row" style={{ marginTop: 'var(--space-3)' }}>
          <Button type="submit" variant="primary">Filtrele</Button>
          {key !== '{}' && <Button variant="ghost" onClick={clearFilters}>Filtreleri temizle</Button>}
          <span className="subtle">Saatler UTC'dir (sunucu kuralı).</span>
        </div>
      </form>
      {loading ? <SkeletonBlock /> : error && rows.length === 0 ? <ErrorState message={error} onRetry={load} /> : rows.length === 0 ? (
        <div className="card"><EmptyState icon="list" title="Kayıt bulunamadı">Filtreleri değiştirip tekrar deneyin.</EmptyState></div>
      ) : (
        <>
          <div className="card card-flush">
            <DataTable caption="Log kayıtları" rows={rows} rowKey={(r) => r.id} columns={[
              { key: 'action', header: 'İşlem', render: (r) => <><span className="cell-title">{r.action}</span><div className="subtle num">{formatDateTime(r.createdAt)}</div></> },
              { key: 'page', header: 'Sayfa', render: (r) => r.page ?? '—' },
              { key: 'user', header: 'Kullanıcı', className: 'wrap-anywhere', render: (r) => r.email ?? r.username ?? 'sistem' },
              { key: 'ip', header: 'IP', className: 'log', render: (r) => r.ip ?? '—' },
              { key: 'details', header: 'Ayrıntı', className: 'wrap-anywhere', render: (r) => r.details ?? '—' },
            ]} />
          </div>
          {error && <p className="error-text" role="alert">{error}</p>}
          <nav className="row-between section" aria-label="Sayfalama">
            <span className="subtle">{rows.length} / {total} kayıt</span>
            {hasMore && <Button variant="secondary" loading={more} onClick={loadMore}>Daha fazla yükle</Button>}
          </nav>
        </>
      )}
    </>
  );
}
