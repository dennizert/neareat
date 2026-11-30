import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/AuthLayout';
import { Tabs } from '../../components/Tabs';
import { DataTable } from '../../components/DataTable';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { Alert, EmptyState, ErrorState, SkeletonBlock, StatusBadge } from '../../components/Feedback';
import { Pager, pageParam } from '../../components/admin/Pager';
import { getReports, handleReport, REPORT_PAGE_SIZE } from '../../api/admin';
import { getErrorMessage } from '../../api/client';
import { useAsync } from '../../hooks/useAsync';
import { useAdminCountsStore } from '../../store/adminCountsStore';
import { toast } from '../../store/toastStore';
import { formatDateTime } from '../../utils/format';
import { REPORT_STATUS, ROLE_LABELS } from '../../utils/adminLabels';
import type { AdminReport, ReportAction } from '../../types/admin';

type Tab = 'PENDING' | 'ALL';
export const NOTE_MAX = 500;
const ACTION_LABEL: Record<ReportAction, string> = { suspend: 'Askıya al', warn: 'Uyar', dismiss: 'Geçersiz say' };

function HandleDialog({ report, onClose, onDone }: { report: AdminReport; onClose: () => void; onDone: (r: AdminReport, action: ReportAction, note: string) => void }) {
  const [note, setNote] = useState('');
  const [confirmSuspend, setConfirmSuspend] = useState(false);
  const [busy, setBusy] = useState<ReportAction | null>(null);
  const busyRef = useRef(false);
  const alreadyHandled = report.status !== 'PENDING';

  async function act(action: ReportAction) {
    if (busyRef.current) return;
    if (action === 'suspend' && !confirmSuspend) { setConfirmSuspend(true); return; }
    busyRef.current = true;
    setBusy(action);
    try {
      const r = await handleReport(report.id, action, note);
      toast(r.message, 'success');
      onDone(report, action, note.trim());
    } catch (err) {
      toast(getErrorMessage(err, 'Şikâyet işlenemedi.'), 'error');
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  const footer = confirmSuspend ? (
    <>
      <Button variant="secondary" disabled={!!busy} onClick={() => setConfirmSuspend(false)}>Geri</Button>
      <Button variant="danger" loading={busy === 'suspend'} onClick={() => act('suspend')}>Evet, askıya al</Button>
    </>
  ) : (
    <>
      <Button variant="secondary" disabled={!!busy} loading={busy === 'dismiss'} onClick={() => act('dismiss')}>Geçersiz say</Button>
      <Button variant="secondary" disabled={!!busy} loading={busy === 'warn'} onClick={() => act('warn')}>Uyar</Button>
      <Button variant="danger" disabled={!!busy} onClick={() => act('suspend')}>Askıya al</Button>
    </>
  );

  return (
    <Dialog open title="Şikâyeti işle" onClose={() => { if (!busyRef.current) onClose(); }} footer={footer}>
      <div className="stack">
        {alreadyHandled && (
          <Alert tone="warning" title="Bu şikâyet daha önce işlendi.">
            Durum: {REPORT_STATUS[report.status]?.label ?? report.status}{report.actionTaken ? ` — ${report.actionTaken}` : ''}. Yeniden işlerseniz şikâyet eden kişiye yeni bildirim gider.
          </Alert>
        )}
        {confirmSuspend ? (
          <p><strong>{report.reported.displayName}</strong> askıya alınacak: uygulamaya ve panele giremez, bütün web oturumları kapanır.</p>
        ) : (
          <>
            <dl className="summary">
              <dt>Şikâyet eden</dt><dd>{report.reporter.displayName}</dd>
              <dt>Şikâyet edilen</dt><dd>{report.reported.displayName} ({ROLE_LABELS[report.reported.role] ?? report.reported.role}){report.reported.isSuspended ? ' · askıda' : ''}</dd>
              <dt>Tarih</dt><dd>{formatDateTime(report.createdAt)}</dd>
            </dl>
            <p className="pre-wrap">{report.reason}</p>
            <div className="field">
              <label className="label" htmlFor="sikayet-not">İşlem notu <span className="opt">(isteğe bağlı)</span></label>
              <textarea id="sikayet-not" className="textarea" rows={3} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value.slice(0, NOTE_MAX))} aria-describedby="sikayet-not-sayac" />
              <span className="counter" id="sikayet-not-sayac">{note.length}/{NOTE_MAX}</span>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

/** `/panel/admin/sikayetler` (#554; tasarım yok — tablo/sekme/modal bileşenleriyle). */
export default function ReportsPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('durum') === 'ALL' ? 'ALL' : 'PENDING';
  const page = pageParam(params.get('sayfa'));
  const list = useAsync(() => getReports(tab, page), [tab, page], 'Şikâyetler yüklenemedi.');
  const pending = useAdminCountsStore((s) => s.pendingReports);
  const setPending = useAdminCountsStore((s) => s.setPendingReports);
  const decrement = useAdminCountsStore((s) => s.decrement);
  const [open, setOpen] = useState<AdminReport | null>(null);

  const pendingTotal = tab === 'PENDING' ? list.data?.total : undefined;
  useEffect(() => { if (pendingTotal != null) setPending(pendingTotal); }, [pendingTotal, setPending]);

  function go(next: { durum?: Tab; sayfa?: number }) {
    const p = new URLSearchParams(params);
    if (next.durum) { if (next.durum === 'ALL') p.set('durum', 'ALL'); else p.delete('durum'); p.delete('sayfa'); }
    if (next.sayfa) { if (next.sayfa > 1) p.set('sayfa', String(next.sayfa)); else p.delete('sayfa'); }
    setParams(p, { replace: !next.sayfa });
  }

  function onDone(r: AdminReport, action: ReportAction, note: string) {
    setOpen(null);
    if (r.status === 'PENDING') decrement('pendingReports');
    list.setData((prev) => {
      if (!prev) return prev;
      if (tab === 'PENDING') return { ...prev, reports: prev.reports.filter((x) => x.id !== r.id), total: Math.max(0, prev.total - 1) };
      return {
        ...prev,
        reports: prev.reports.map((x) => (x.id === r.id ? {
          ...x,
          status: action === 'dismiss' ? 'DISMISSED' : 'RESOLVED',
          actionTaken: note || ACTION_LABEL[action],
          reported: action === 'suspend' ? { ...x.reported, isSuspended: true } : x.reported,
        } : x)),
      };
    });
  }

  const rows = list.data?.reports ?? [];
  return (
    <>
      <PageHeader title="Şikâyetler" description="Kullanıcıların birbirleri hakkındaki şikâyetleri." />
      <Tabs label="Şikâyet durumu" items={[{ key: 'PENDING', label: 'Bekleyen', count: pending }, { key: 'ALL', label: 'Tümü' }]} value={tab} onChange={(k) => go({ durum: k })} />
      {list.loading && !list.data ? <SkeletonBlock /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : rows.length === 0 ? (
        <div className="card"><EmptyState icon="check-circle" title={tab === 'PENDING' ? 'Bekleyen şikâyet yok' : 'Şikâyet yok'}>Yeni şikâyetler burada görünür.</EmptyState></div>
      ) : (
        <>
          <div className="card card-flush">
            <DataTable caption="Şikâyetler" rows={rows} rowKey={(r) => r.id} columns={[
              { key: 'reported', header: 'Şikâyet edilen', render: (r) => (
                <>
                  <span className="cell-title">{r.reported.displayName}</span>
                  <div className="subtle wrap-anywhere">{r.reported.email} · {ROLE_LABELS[r.reported.role] ?? r.reported.role}</div>
                  {r.reported.isSuspended && <StatusBadge tone="danger">Askıda</StatusBadge>}
                </>
              ) },
              { key: 'reporter', header: 'Şikâyet eden', className: 'wrap-anywhere', render: (r) => r.reporter.displayName },
              { key: 'reason', header: 'Neden', className: 'wrap-anywhere', render: (r) => r.reason },
              { key: 'date', header: 'Tarih', className: 'num', render: (r) => formatDateTime(r.createdAt) },
              { key: 'status', header: 'Durum', render: (r) => (
                <>
                  <StatusBadge tone={REPORT_STATUS[r.status]?.tone ?? 'neutral'}>{REPORT_STATUS[r.status]?.label ?? r.status}</StatusBadge>
                  {r.actionTaken && <div className="subtle">{r.actionTaken}</div>}
                </>
              ) },
            ]} actions={(r) => <Button size="sm" variant="secondary" onClick={() => setOpen(r)}>İşle</Button>} />
          </div>
          {list.data && <Pager page={page} pageSize={REPORT_PAGE_SIZE} total={list.data.total} onPage={(p) => go({ sayfa: p })} />}
        </>
      )}
      {open && <HandleDialog report={open} onClose={() => setOpen(null)} onDone={onDone} />}
    </>
  );
}
