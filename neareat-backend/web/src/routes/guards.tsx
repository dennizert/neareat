import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { canUsePanel, isEmailVerified, safeReturnPath, useSessionStore } from '../store/sessionStore';
import { AuthLayout } from '../components/AuthLayout';
import { EmptyState } from '../components/Feedback';
import { Button } from '../components/Button';
import VerifyEmailPrompt from '../pages/VerifyEmailPrompt';

export function FullPageLoading() {
  return (
    <main className="auth" id="icerik" aria-busy="true">
      <div role="status" className="subtle">Yükleniyor…</div>
    </main>
  );
}

/** Oturum sorgusu 401 dışı bir hatayla döndü (429/5xx/ağ): girişe atmadan "Tekrar dene". */
export function SessionErrorScreen() {
  const message = useSessionStore((s) => s.bootstrapError);
  const bootstrap = useSessionStore((s) => s.bootstrap);
  return (
    <AuthLayout title="Bağlantı sorunu">
      <div style={{ padding: 'var(--space-4) 0' }}>
        <EmptyState icon="alert" tone="warning" title="Oturum bilgisi alınamadı" action={<Button variant="primary" onClick={() => bootstrap()}>Tekrar dene</Button>}>
          {message ?? 'Lütfen tekrar deneyin.'}
        </EmptyState>
      </div>
    </AuthLayout>
  );
}

/**
 * Oturum yoksa her panel yolu `/giris?donus=<yol>`'a gider; girişten sonra o yola dönülür.
 * Faz 2: admin oturumu restoran yollarına giremez → `/admin` (#551).
 */
export function RequireSession({ children }: { children: ReactNode }) {
  const status = useSessionStore((s) => s.status);
  const role = useSessionStore((s) => s.user?.role);
  const location = useLocation();
  if (status === 'unknown' || status === 'loading') return <FullPageLoading />;
  if (status === 'error') return <SessionErrorScreen />;
  if (status !== 'authenticated') {
    const from = location.pathname + location.search;
    const q = from && from !== '/' ? `?donus=${encodeURIComponent(from)}` : '';
    return <Navigate to={`/giris${q}`} replace state={{ from }} />;
  }
  if (role === 'ADMIN') return <Navigate to="/admin" replace />;
  return <>{children}</>;
}

/** E-posta doğrulanmamışsa engelleyici doğrulama ekranı (kullanıcı kararı). */
export function RequireVerifiedEmail({ children }: { children: ReactNode }) {
  const user = useSessionStore((s) => s.user);
  if (!isEmailVerified(user)) return <VerifyEmailPrompt />;
  return <>{children}</>;
}

/** PENDING/REJECTED restoran panel yollarına giremez → başvuru durumu (FAZ1 §4-7). */
export function RequireApproved({ children }: { children: ReactNode }) {
  const restaurant = useSessionStore((s) => s.restaurant);
  if (!canUsePanel(restaurant)) return <Navigate to="/basvuru-durumu" replace />;
  return <>{children}</>;
}

/** Giriş/başvuru ekranları: zaten oturum varsa panele (veya durum ekranına) yönlendirir. */
export function PublicOnly({ children }: { children: ReactNode }) {
  const status = useSessionStore((s) => s.status);
  const restaurant = useSessionStore((s) => s.restaurant);
  const role = useSessionStore((s) => s.user?.role);
  const location = useLocation();
  if (status === 'unknown' || status === 'loading') return <FullPageLoading />;
  if (status === 'error') return <SessionErrorScreen />;
  if (status === 'authenticated' && role === 'ADMIN') return <Navigate to="/admin" replace />;
  if (status === 'authenticated') {
    const back = safeReturnPath(new URLSearchParams(location.search).get('donus'));
    return <Navigate to={canUsePanel(restaurant) ? (back ?? '/') : '/basvuru-durumu'} replace />;
  }
  return <>{children}</>;
}
