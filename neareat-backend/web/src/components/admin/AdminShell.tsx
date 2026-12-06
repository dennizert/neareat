import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from '../Icon';
import { ThemeToggle } from '../ThemeToggle';
import { Dialog } from '../Dialog';
import { Button } from '../Button';
import { Alert } from '../Feedback';
import { SessionTimeoutWarning } from './SessionTimeoutWarning';
import { useVisiblePolling } from '../../hooks/useVisiblePolling';
import { getErrorMessage } from '../../api/client';
import { useSessionStore } from '../../store/sessionStore';
import { useAdminCountsStore } from '../../store/adminCountsStore';
import { isLowRecovery } from '../../utils/adminMfa';
import { initials } from '../../utils/format';

type Badge = 'applications' | 'reports' | 'placeRequests';
interface NavItem { to: string; label: string; icon: string; badge?: Badge }
interface NavGroup { title: string; items: NavItem[] }

/** BILESENLER §2 SideNav — admin grupları: Genel / Yönetim / Sistem (#551). */
export const ADMIN_NAV_GROUPS: NavGroup[] = [
  { title: 'Genel', items: [
    { to: '/admin', label: 'Metrikler', icon: 'gauge' },
  ] },
  { title: 'Yönetim', items: [
    { to: '/admin/onaylar', label: 'Restoran onayları', icon: 'store', badge: 'applications' },
    { to: '/admin/kullanicilar', label: 'Kullanıcılar', icon: 'users' },
    { to: '/admin/sikayetler', label: 'Şikâyetler', icon: 'alert', badge: 'reports' },
    { to: '/admin/yorumlar', label: 'Yorumlar', icon: 'star' },
    { to: '/admin/yer-talepleri', label: 'Yer talepleri', icon: 'pin', badge: 'placeRequests' },
  ] },
  { title: 'Sistem', items: [
    { to: '/admin/loglar', label: 'Loglar', icon: 'list' },
    { to: '/admin/abonelikler', label: 'Abonelikler', icon: 'card' },
    { to: '/admin/hesap-guvenligi', label: 'Hesap güvenliği', icon: 'shield' },
  ] },
];

/** Rozet yoklaması: tek istek (`GET /admin/badge-counts`), yalnızca görünür sekmede, oturumu uzatmaz. */
const BADGE_POLL_MS = 60_000;

export function AdminShell() {
  const user = useSessionStore((s) => s.user);
  const logout = useSessionStore((s) => s.logout);
  const { pendingApplications, pendingReports, pendingPlaceRequests, recoveryCodesRemaining: remainingCodes, refresh, loadMfaSummary, reset } = useAdminCountsStore();
  const navigate = useNavigate();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const name = user?.displayName || 'Yönetici';

  useEffect(() => { refresh(); }, [refresh]);
  // Kalan kurtarma kodu: her açılışta bir kez (yeni sekme/oturumda da uyarı kalıcı).
  useEffect(() => { loadMfaSummary(); }, [loadMfaSummary]);
  useVisiblePolling(refresh, BADGE_POLL_MS);

  const closeDrawer = useCallback((returnFocus = true) => {
    setDrawerOpen(false);
    if (returnFocus) menuBtnRef.current?.focus();
  }, []);
  useEffect(() => { setDrawerOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!drawerOpen) return;
    sidebarRef.current?.querySelector<HTMLElement>('.nav-link')?.focus();
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') closeDrawer(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen, closeDrawer]);

  async function doLogout() {
    if (busy) return;
    setBusy(true);
    try {
      await logout();
    } catch (err) {
      setLogoutError(getErrorMessage(err, 'Sunucuya ulaşılamadı.'));
      setBusy(false);
      return;
    }
    setBusy(false);
    setLogoutError(null);
    reset();
    navigate('/admin/giris', { replace: true });
  }

  const badgeValue = (b?: Badge) => (b === 'applications' ? pendingApplications : b === 'reports' ? pendingReports : b === 'placeRequests' ? pendingPlaceRequests : null);

  return (
    <>
      <a className="skip-link" href="#icerik">İçeriğe atla</a>
      <div className="app" data-drawer={drawerOpen ? 'open' : undefined}>
        <aside className="sidebar" id="yan-menu" aria-label="Ana menü" ref={sidebarRef}>
          <div className="sidebar-brand">
            <div>
              <Link className="logo" to="/admin" aria-label="Eatlas yönetici ana sayfa">Eatlas</Link>
              <span className="role">Yönetici Paneli</span>
            </div>
            <button type="button" className="btn btn-ghost btn-icon close-btn" aria-label="Menüyü kapat" onClick={() => closeDrawer()}>
              <Icon name="x" />
            </button>
          </div>
          <nav aria-label="Yönetici paneli">
            {ADMIN_NAV_GROUPS.map((g) => (
              <div className="nav-group" key={g.title}>
                <div className="nav-group-title" id={`ang-${g.title}`}>{g.title}</div>
                <ul role="list" aria-labelledby={`ang-${g.title}`} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {g.items.map((it) => {
                    const n = badgeValue(it.badge);
                    return (
                      <li key={it.to}>
                        <NavLink className="nav-link" to={it.to} end={it.to === '/admin'}>
                          <Icon name={it.icon} />
                          <span>{it.label}</span>
                          {n ? <span className="badge badge-danger no-dot" aria-label={`${n} bekleyen`}>{n > 99 ? '99+' : n}</span> : null}
                        </NavLink>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
          <div className="sidebar-foot">
            <button type="button" className="nav-link" onClick={doLogout} aria-busy={busy || undefined}>
              <Icon name="logout" /><span>Çıkış</span>
            </button>
          </div>
        </aside>
        <div className="drawer-backdrop" onClick={() => closeDrawer()} />
        <div className="main">
          <header className="topbar">
            <button
              ref={menuBtnRef}
              type="button"
              className="btn btn-ghost btn-icon menu-btn"
              aria-controls="yan-menu"
              aria-expanded={drawerOpen}
              aria-label="Menüyü aç"
              onClick={() => setDrawerOpen(true)}
            >
              <Icon name="menu" />
            </button>
            <span className="topbar-title">Sistem Yöneticisi</span>
            <div className="topbar-actions">
              <ThemeToggle />
              <span className="avatar" title={name} aria-hidden="true">{initials(name)}</span>
            </div>
          </header>
          <main className="content" id="icerik" tabIndex={-1}>
            <SessionTimeoutWarning />
            {isLowRecovery(remainingCodes) && (
              <div className="section">
                <Alert tone="warning" icon="lock" title={`${remainingCodes} kurtarma kodunuz kaldı.`} action={<Link className="btn btn-secondary btn-sm" to="/admin/hesap-guvenligi">Kodları yenile</Link>}>
                  Kodlarınız tükenmeden Hesap güvenliği sayfasından yenilerini üretin.
                </Alert>
              </div>
            )}
            <Outlet />
          </main>
        </div>
      </div>
      <Dialog
        open={!!logoutError}
        title="Çıkış yapılamadı"
        onClose={() => setLogoutError(null)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setLogoutError(null)}>Kapat</Button>
            <Button variant="primary" loading={busy} onClick={doLogout}>Tekrar dene</Button>
          </>
        )}
      >
        <p className="muted">{logoutError} Oturumunuz bu cihazda hâlâ açık.</p>
      </Dialog>
    </>
  );
}
