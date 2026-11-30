/**
 * Admin yol korumaları (#551, FAZ2-ANALIZ §3-A/B, V1). Restoran korumalarından ayrı:
 *  - Oturumsuz → `/admin/giris?donus=<yol>` (girişten sonra o admin sayfasına dönülür).
 *  - Restoran oturumu `/admin/*` → restoran paneli (`/`).
 *  - Admin, 2FA tamamlanmadan kabuğu ve menüyü göremez: `mfa:'enroll'` → kurulum,
 *    `mfa:'required'` → TOTP ekranı. Sunucu da 403 `MFA_REQUIRED` ile reddeder; bu ikinci kat.
 */
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { FullPageLoading, SessionErrorScreen } from './guards';
import { safeAdminReturnPath, useSessionStore } from '../store/sessionStore';
import type { MfaState } from '../types';

export const ADMIN_LOGIN_PATH = '/admin/giris';
export const ADMIN_ENROLL_PATH = '/admin/2fa-kurulum';
export const ADMIN_TOTP_PATH = '/admin/2fa';

function withReturn(path: string, from: string | null): string {
  const back = safeAdminReturnPath(from);
  return back && back !== '/admin' ? `${path}?donus=${encodeURIComponent(back)}` : path;
}

/** 2FA durumuna göre admin'in gitmesi gereken yol. */
export function adminPathForMfa(mfa: MfaState | null, from: string | null = null): string {
  if (mfa === 'enroll') return withReturn(ADMIN_ENROLL_PATH, from);
  if (mfa === 'required') return withReturn(ADMIN_TOTP_PATH, from);
  return safeAdminReturnPath(from) ?? '/admin';
}

function useGuardState() {
  const status = useSessionStore((s) => s.status);
  const role = useSessionStore((s) => s.user?.role);
  const mfa = useSessionStore((s) => s.mfa);
  const location = useLocation();
  const here = location.pathname + location.search;
  const donus = new URLSearchParams(location.search).get('donus');
  return { status, role, mfa, here, donus };
}

/** Admin kabuğu ve bütün admin sayfaları. */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const { status, role, mfa, here } = useGuardState();
  if (status === 'unknown' || status === 'loading') return <FullPageLoading />;
  if (status === 'error') return <SessionErrorScreen />;
  if (status !== 'authenticated') return <Navigate to={withReturn(ADMIN_LOGIN_PATH, here)} replace />;
  if (role !== 'ADMIN') return <Navigate to="/" replace />;
  if (mfa !== 'none') return <Navigate to={adminPathForMfa(mfa, here)} replace />;
  return <>{children}</>;
}

/** `/admin/giris`: oturum varsa uygun yere. */
export function AdminPublicOnly({ children }: { children: ReactNode }) {
  const { status, role, mfa, donus } = useGuardState();
  if (status === 'unknown' || status === 'loading') return <FullPageLoading />;
  if (status === 'error') return <SessionErrorScreen />;
  if (status === 'authenticated') {
    if (role !== 'ADMIN') return <Navigate to="/" replace />;
    return <Navigate to={adminPathForMfa(mfa, donus)} replace />;
  }
  return <>{children}</>;
}

/** 2FA kurulum / doğrulama ekranları: yalnızca ilgili `mfa` durumundaki admin oturumu. */
export function RequireAdminMfaStep({ step, children, whenDone }: { step: 'enroll' | 'required'; children: ReactNode; whenDone?: ReactNode }) {
  const { status, role, mfa, here, donus } = useGuardState();
  if (status === 'unknown' || status === 'loading') return <FullPageLoading />;
  if (status === 'error') return <SessionErrorScreen />;
  if (status !== 'authenticated') return <Navigate to={withReturn(ADMIN_LOGIN_PATH, donus ?? here)} replace />;
  if (role !== 'ADMIN') return <Navigate to="/" replace />;
  if (mfa === step) return <>{children}</>;
  if (mfa === 'none' && whenDone) return <>{whenDone}</>;
  return <Navigate to={adminPathForMfa(mfa, donus)} replace />;
}
