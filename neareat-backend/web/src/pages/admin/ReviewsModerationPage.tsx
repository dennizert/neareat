import { useRef, useState } from 'react';
import { PageHeader } from '../../components/AuthLayout';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/Dialog';
import { EmptyState, ErrorState, SkeletonBlock } from '../../components/Feedback';
import { deleteReview, getRecentReviews } from '../../api/admin';
import { getErrorMessage, getStatus } from '../../api/client';
import { useAsync } from '../../hooks/useAsync';
import { toast } from '../../store/toastStore';
import { formatDateTime } from '../../utils/format';
import type { AdminReview } from '../../types/admin';

export const REVIEW_PREVIEW_CHARS = 240;

/** Yorum metni DÜZ METİN olarak (React metin düğümü) gösterilir; HTML yorumlanmaz. */
function ReviewBody({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > REVIEW_PREVIEW_CHARS;
  return (
    <p className="pre-wrap" style={{ margin: 'var(--space-2) 0 0' }}>
      {long && !open ? `${text.slice(0, REVIEW_PREVIEW_CHARS).trimEnd()}…` : text}
      {long && <> <button type="button" className="btn-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'daha az' : 'devamı'}</button></>}
    </p>
  );
}

/** `/panel/admin/yorumlar` (#555; tasarım yok). Bayrak sistemi yok → son 50 yorum. */
export default function ReviewsModerationPage() {
  const list = useAsync(getRecentReviews, [], 'Yorumlar yüklenemedi.');
  const [target, setTarget] = useState<AdminReview | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const remove = (id: string) => list.setData((prev) => (prev ? prev.filter((r) => r.id !== id) : prev));

  async function confirm() {
    if (!target || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await deleteReview(target.id);
      remove(target.id);
      toast('Yorum silindi.', 'success');
      setTarget(null);
    } catch (err) {
      if (getStatus(err) === 404) {
        remove(target.id);
        toast('Yorum zaten silinmiş.', 'info');
        setTarget(null);
      } else {
        toast(getErrorMessage(err, 'Yorum silinemedi.'), 'error');
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const rows = list.data ?? [];
  return (
    <>
      <PageHeader title="Yorumlar" description="Son 50 yorum gösteriliyor (en yeni üstte)." action={<Button variant="secondary" onClick={list.reload} loading={list.loading}>Yenile</Button>} />
      {list.loading && !list.data ? <SkeletonBlock /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : rows.length === 0 ? (
        <div className="card"><EmptyState icon="star" title="Henüz yorum yok" /></div>
      ) : (
        <ul className="card" role="list" aria-label="Son yorumlar" style={{ listStyle: 'none', margin: 0 }}>
          {rows.map((r) => (
            <li key={r.id} className="review">
              <div className="row-between">
                <div style={{ minWidth: 0 }}>
                  <strong>{r.user?.displayName ?? 'Silinmiş kullanıcı'}</strong>
                  <span className="subtle"> · {r.user?.email ?? '—'}</span>
                  <div className="subtle wrap-anywhere">Mekân: <span className="log">{r.placeId}</span> · <span className="num">{formatDateTime(r.createdAt)}</span></div>
                </div>
                <div className="row">
                  <span className="badge badge-info no-dot" aria-label={`Puan ${r.rating} / 5`}>{r.rating}/5</span>
                  <Button size="sm" variant="danger" icon="trash" onClick={() => setTarget(r)}>Sil</Button>
                </div>
              </div>
              <ReviewBody text={r.body ?? ''} />
              {r.reply?.content && <div className="reply"><strong>Restoran yanıtı:</strong> <span className="pre-wrap">{r.reply.content}</span></div>}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={!!target}
        title="Yorum silinsin mi?"
        message={<p>{target?.user?.displayName ?? 'Kullanıcının'} yorumu kalıcı olarak silinecek. Bu işlem geri alınamaz ve denetim kaydına yazılır.</p>}
        confirmLabel="Sil"
        tone="danger"
        busy={busy}
        onConfirm={confirm}
        onClose={() => { if (!busyRef.current) setTarget(null); }}
      />
    </>
  );
}
