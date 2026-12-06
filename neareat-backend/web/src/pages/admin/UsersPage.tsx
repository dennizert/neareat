import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/AuthLayout';
import { DataTable } from '../../components/DataTable';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/Dialog';
import { EmptyState, ErrorState, SkeletonBlock, StatusBadge } from '../../components/Feedback';
import { Icon } from '../../components/Icon';
import { Pager, pageParam } from '../../components/admin/Pager';
import { getUsers, suspendUser, unsuspendUser, USER_PAGE_SIZE } from '../../api/admin';
import { getErrorMessage } from '../../api/client';
import { useAsync } from '../../hooks/useAsync';
import { useSessionStore } from '../../store/sessionStore';
import { toast } from '../../store/toastStore';
import { formatDateShort } from '../../utils/format';
import { levelForStars, ROLE_LABELS, subscriptionStatus } from '../../utils/adminLabels';
import type { UserRole } from '../../types';
import type { AdminUserRow } from '../../types/admin';

export const SEARCH_DEBOUNCE_MS = 300;
type RoleFilter = UserRole | 'ALL';
const ROLES: UserRole[] = ['USER', 'RESTAURANT', 'ADMIN'];
const isRole = (v: string | null): v is RoleFilter => v === 'ALL' || v === 'USER' || v === 'RESTAURANT' || v === 'ADMIN';
type StatusFilter = 'all' | 'active' | 'suspended';

/** `/panel/admin/kullanicilar` (#554, tasarım `admin-kullanicilar.html`). */
export default function UsersPage() {
  const me = useSessionStore((s) => s.user?.id);
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const rolParam = params.get('rol');
  const role: RoleFilter = isRole(rolParam) ? rolParam : 'USER';
  const page = pageParam(params.get('sayfa'));
  const statusFilter = (['active', 'suspended'].includes(params.get('durum') ?? '') ? params.get('durum') : 'all') as StatusFilter;
  const [search, setSearch] = useState(q);
  const list = useAsync(() => getUsers({ search: q || undefined, role, page }), [q, role, page], 'Kullanıcılar yüklenemedi.');
  const [target, setTarget] = useState<{ user: AdminUserRow; action: 'suspend' | 'unsuspend' } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  /**
   * URL'yi EN GÜNCEL parametreler üzerinden günceller (#554). Gecikmeli arama zamanlayıcısı
   * eski render'ın kapanışını taşır; React Router'ın işlevsel `setSearchParams`'ı da o render'ın
   * `searchParams`'ını kullandığından yetmez. Bu yüzden son parametreler ve ayarlayıcı ref'te.
   */
  const latest = useRef({ params, setParams });
  latest.current = { params, setParams };
  function update(next: Record<string, string | null>, resetPage = true) {
    const p = new URLSearchParams(latest.current.params);
    for (const [k, v] of Object.entries(next)) if (v) p.set(k, v); else p.delete(k);
    if (resetPage) p.delete('sayfa');
    latest.current.params = p; // aynı tik içindeki ikinci güncelleme de bunu görsün
    latest.current.setParams(p, { replace: true });
  }

  // Arama 300 ms gecikmeyle sunucuya gider.
  useEffect(() => {
    if (search.trim() === q) return;
    const t = window.setTimeout(() => update({ q: search.trim() || null }), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  async function confirm() {
    if (!target || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const { user, action } = target;
    try {
      const r = action === 'suspend' ? await suspendUser(user.id) : await unsuspendUser(user.id);
      list.setData((prev) => (prev ? { ...prev, users: prev.users.map((u) => (u.id === user.id ? { ...u, isSuspended: r.isSuspended } : u)) } : prev));
      toast(action === 'suspend' ? `${user.displayName} askıya alındı.` : `${user.displayName} etkinleştirildi.`, 'success');
      setTarget(null);
    } catch (err) {
      toast(getErrorMessage(err, 'İşlem yapılamadı.'), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const all = list.data?.users ?? [];
  const rows = statusFilter === 'all' ? all : all.filter((u) => (statusFilter === 'suspended' ? u.isSuspended : !u.isSuspended));
  const nf = new Intl.NumberFormat('tr-TR');

  return (
    <>
      <PageHeader title="Kullanıcılar" description={list.data ? `${nf.format(list.data.total)} hesap${role === 'ALL' ? '' : ` (${ROLE_LABELS[role].toLocaleLowerCase('tr')})`}` : undefined} />
      <div className="card section">
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,200px),1fr))' }}>
          <div className="field" style={{ margin: 0 }}>
            <label className="label" htmlFor="kq">Ara</label>
            <div className="input-group">
              <input className="input" id="kq" type="search" placeholder="Ad veya e-posta" value={search} onChange={(e) => setSearch(e.target.value)} />
              <span className="input-action" style={{ display: 'grid', placeItems: 'center' }} aria-hidden="true"><Icon name="search" /></span>
            </div>
          </div>
          <div className="field" style={{ margin: 0 }}>
            <label className="label" htmlFor="krol">Rol</label>
            <select className="select" id="krol" value={role} onChange={(e) => update({ rol: e.target.value === 'USER' ? null : e.target.value })}>
              <option value="ALL">Tümü</option>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </select>
          </div>
          <div className="field" style={{ margin: 0 }}>
            <label className="label" htmlFor="kdur">Durum (bu sayfada)</label>
            <select className="select" id="kdur" value={statusFilter} onChange={(e) => update({ durum: e.target.value === 'all' ? null : e.target.value }, false)}>
              <option value="all">Tümü</option>
              <option value="active">Aktif</option>
              <option value="suspended">Askıda</option>
            </select>
          </div>
        </div>
      </div>
      {list.loading && !list.data ? <SkeletonBlock /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : rows.length === 0 ? (
        <div className="card"><EmptyState icon="users" title="Kullanıcı bulunamadı">{statusFilter !== 'all' ? 'Durum filtresi yalnızca bu sayfadaki kayıtlara uygulanır.' : 'Aramayı ya da rol filtresini değiştirin.'}</EmptyState></div>
      ) : (
        <div className="card card-flush">
          <DataTable caption="Kullanıcı listesi" rows={rows} rowKey={(u) => u.id} columns={[
            { key: 'user', header: 'Kullanıcı', render: (u) => <><span className="cell-title">{u.displayName}</span><div className="subtle wrap-anywhere">{u.email}</div></> },
            { key: 'role', header: 'Rol', render: (u) => ROLE_LABELS[u.role] ?? u.role },
            { key: 'level', header: 'Seviye', render: (u) => (u.role === 'USER' ? `L${levelForStars(u.starCount)}` : '—') },
            { key: 'status', header: 'Durum', render: (u) => (u.isSuspended ? <StatusBadge tone="danger">Askıda</StatusBadge> : <StatusBadge tone="success">Aktif</StatusBadge>) },
            { key: 'sub', header: 'Abonelik', render: (u) => (u.subscription ? subscriptionStatus(u.subscription.status).label : '—') },
            { key: 'created', header: 'Kayıt', className: 'num', render: (u) => formatDateShort(u.createdAt) },
          ]} actions={(u) => {
            if (u.id === me) return <span className="subtle">—</span>;
            return u.isSuspended
              ? <Button size="sm" variant="secondary" onClick={() => setTarget({ user: u, action: 'unsuspend' })}>Etkinleştir</Button>
              : <Button size="sm" variant="secondary" onClick={() => setTarget({ user: u, action: 'suspend' })}>Askıya al</Button>;
          }} />
        </div>
      )}
      {list.data && <Pager page={page} pageSize={USER_PAGE_SIZE} total={list.data.total} onPage={(p) => update({ sayfa: p > 1 ? String(p) : null }, false)} />}
      <ConfirmDialog
        open={!!target}
        title={target?.action === 'suspend' ? 'Hesabı askıya al' : 'Hesabı etkinleştir'}
        message={target?.action === 'suspend'
          ? <p><strong>{target.user.displayName}</strong> uygulamaya ve panele giremez; kullanıcının bütün web oturumları kapanır.</p>
          : <p><strong>{target?.user.displayName}</strong> yeniden giriş yapabilir.</p>}
        confirmLabel={target?.action === 'suspend' ? 'Askıya al' : 'Etkinleştir'}
        tone={target?.action === 'suspend' ? 'danger' : 'primary'}
        busy={busy}
        onConfirm={confirm}
        onClose={() => { if (!busyRef.current) setTarget(null); }}
      />
    </>
  );
}
