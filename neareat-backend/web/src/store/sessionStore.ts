/**
 * Oturum durumu. Kaynağı her zaman backend: kalıcı depolama YOK (çerez HttpOnly, CSRF token
 * bellekte). Sayfa yenilenince `bootstrap()` → `GET /api/auth/web/session`.
 */
import { create } from 'zustand';
import * as client from '../api/client';
import { loginAdminWeb } from '../api/admin';
import { resetActivity } from '../utils/sessionTimer';
import type { MfaState, RestaurantSummary, SessionUser, WebSessionPayload } from '../types';

/**
 * `error`: oturum sorgusu 401 DIŞINDA bir hatayla döndü (429/5xx/ağ). Çerez geçerli olabilir;
 * kullanıcı giriş ekranına atılmaz, "Tekrar dene" ekranı gösterilir.
 */
export type SessionStatus = 'unknown' | 'loading' | 'anonymous' | 'authenticated' | 'error';
/** Giriş ekranında gösterilecek bilgi. */
export type SessionNotice = 'expired' | 'loggedOut' | 'applicationReceived' | 'emailVerified'
  /** Admin: 2FA adımında 5 hatalı deneme → sunucu oturumu sildi; baştan giriş. */
  | 'mfaReset'
  /** Admin: 2FA adımında hesap kilitlendi (429 ACCOUNT_LOCKED; sunucu oturumu sildi). */
  | 'accountLocked'
  | null;

interface SessionState {
  status: SessionStatus;
  user: SessionUser | null;
  restaurant: RestaurantSummary | null;
  /** Admin oturumunun 2FA durumu (#547). Restoranda her zaman `'none'`; oturumsuzken `null`. */
  mfa: MfaState | null;
  /** Admin oturumunun boşta ve mutlak bitişi (ms; #558 oturum yanıtı). Restoranda `null`. */
  idleExpiresAt: number | null;
  absoluteExpiresAt: number | null;
  notice: SessionNotice;
  /** `status === 'error'` iken gösterilecek metin. */
  bootstrapError: string | null;
  /** Başvurudan hemen sonra doğrulama ekranında "e-posta gönderdik" bilgisi. */
  verificationJustSent: boolean;
  bootstrap: () => Promise<void>;
  /** Oturumu sessizce yeniden çeker (ör. e-posta doğrulandıktan sonra). */
  refresh: () => Promise<boolean>;
  loginEmail: (email: string, password: string) => Promise<void>;
  loginGoogle: (credential: string) => Promise<void>;
  /** Faz 2: ayrı admin giriş ucu. Başarıda `mfa` 'enroll' ya da 'required' olur. */
  loginAdmin: (email: string, password: string) => Promise<void>;
  setMfa: (mfa: MfaState) => void;
  /** Sunucu onaylamazsa FIRLATIR ve yerel oturum korunur. */
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  /** 401 vb. ile oturumu yerelde düşürür. */
  clear: (notice?: SessionNotice) => void;
  setNotice: (notice: SessionNotice) => void;
  setRestaurant: (r: RestaurantSummary | null) => void;
  /** Bir istek `403 EMAIL_NOT_VERIFIED` döndü. */
  markEmailUnverified: () => void;
  setVerificationJustSent: (v: boolean) => void;
}

/**
 * Restoran giriş ucundan yalnızca RESTAURANT girebilir (FAZ1-ANALIZ §4-1). ADMIN Faz 2'de
 * ayrı uçtan (`/panel/admin/giris`) girer. Backend de reddeder; bu ikinci kat.
 */
export class WrongRoleError extends Error {
  constructor() {
    super('Bu panel restoran sahipleri içindir.');
    this.name = 'WrongRoleError';
  }
}

/** E-posta doğrulanmamışsa panel engellenir (kullanıcı kararı). Alan yoksa doğrulanmış sayılır. */
export function isEmailVerified(user: SessionUser | null): boolean {
  return user?.emailVerified !== false;
}

/** Web oturumu açabilen roller (Faz 2: ADMIN eklendi). USER oturumu panelde anonim sayılır. */
function isPanelRole(session: WebSessionPayload | null): session is WebSessionPayload {
  return !!session && (session.user.role === 'RESTAURANT' || session.user.role === 'ADMIN');
}

function ms(v: string | null | undefined): number | null {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : t;
}

function adminFields(session: WebSessionPayload) {
  return {
    mfa: session.user.role === 'ADMIN' ? (session.mfa ?? 'required') : ('none' as MfaState),
    idleExpiresAt: ms(session.idleExpiresAt),
    absoluteExpiresAt: ms(session.absoluteExpiresAt),
  };
}

async function resolve(session: WebSessionPayload | null): Promise<{ user: SessionUser | null; restaurant: RestaurantSummary | null }> {
  if (!session) return { user: null, restaurant: null };
  // Admin'in restoran özeti yoktur.
  if (session.user.role === 'ADMIN') return { user: session.user, restaurant: null };
  // Doğrulanmamış hesapta restoran uçları 403 EMAIL_NOT_VERIFIED döner; doğrulama ekranı
  // restoran bilgisine ihtiyaç duymaz.
  if (!isEmailVerified(session.user)) return { user: session.user, restaurant: null };
  try {
    const restaurant = await client.fetchRestaurantSummary(session);
    return { user: session.user, restaurant };
  } catch (err) {
    if (client.getStatus(err) === 403 && client.getErrorCode(err) === client.EMAIL_NOT_VERIFIED_CODE) {
      return { user: { ...session.user, emailVerified: false }, restaurant: null };
    }
    throw err;
  }
}

export const useSessionStore = create<SessionState>((set, get) => ({
  status: 'unknown',
  user: null,
  restaurant: null,
  mfa: null,
  idleExpiresAt: null,
  absoluteExpiresAt: null,
  notice: null,
  bootstrapError: null,
  verificationJustSent: false,

  async bootstrap() {
    if (get().status === 'loading') return;
    set({ status: 'loading', bootstrapError: null });
    try {
      const session = await client.fetchSession(); // yalnızca 401 → null
      if (!isPanelRole(session)) {
        set({ status: 'anonymous', user: null, restaurant: null, mfa: null, idleExpiresAt: null, absoluteExpiresAt: null });
        return;
      }
      const { user, restaurant } = await resolve(session);
      set({ status: 'authenticated', user, restaurant, ...adminFields(session) });
    } catch (err) {
      const status = client.getStatus(err);
      const message = status === 429
        ? 'Çok fazla istek yapıldı. Lütfen biraz bekleyip tekrar deneyin.'
        : client.getErrorMessage(err, 'Oturum bilgisi alınamadı. Lütfen tekrar deneyin.');
      set({ status: 'error', bootstrapError: message });
    }
  },

  async refresh() {
    const session = await client.fetchSession();
    if (!isPanelRole(session)) {
      set({ status: 'anonymous', user: null, restaurant: null, mfa: null, idleExpiresAt: null, absoluteExpiresAt: null });
      return false;
    }
    const { user, restaurant } = await resolve(session);
    set({ status: 'authenticated', user, restaurant, bootstrapError: null, ...adminFields(session) });
    return true;
  },

  async loginEmail(email, password) {
    const session = await client.loginWithPassword(email, password);
    await applyLogin(session);
  },

  async loginGoogle(credential) {
    const session = await client.loginWithGoogle(credential);
    await applyLogin(session);
  },

  async loginAdmin(email, password) {
    const session = await loginAdminWeb(email, password);
    if (!session || session.user.role !== 'ADMIN') {
      // Backend admin ucunda başka rolü zaten reddeder (401, genel mesaj); bu ikinci kat.
      if (session) await client.logout().catch(() => {});
      throw new WrongRoleError();
    }
    set({ status: 'authenticated', user: session.user, restaurant: null, notice: null, bootstrapError: null, ...adminFields(session) });
  },

  setMfa(mfa) {
    set({ mfa });
  },

  async logout() {
    await client.logout();
    resetActivity();
    set({ status: 'anonymous', user: null, restaurant: null, mfa: null, idleExpiresAt: null, absoluteExpiresAt: null, notice: 'loggedOut', verificationJustSent: false });
  },

  async logoutAll() {
    await client.logoutAll();
    resetActivity();
    set({ status: 'anonymous', user: null, restaurant: null, mfa: null, idleExpiresAt: null, absoluteExpiresAt: null, notice: 'loggedOut', verificationJustSent: false });
  },

  clear(notice = null) {
    client.setCsrfToken(null);
    set({ status: 'anonymous', user: null, restaurant: null, mfa: null, idleExpiresAt: null, absoluteExpiresAt: null, notice, verificationJustSent: false });
  },

  setNotice(notice) {
    set({ notice });
  },

  setRestaurant(restaurant) {
    set({ restaurant });
  },

  markEmailUnverified() {
    const u = get().user;
    if (u && u.emailVerified !== false) set({ user: { ...u, emailVerified: false } });
  },

  setVerificationJustSent(v) {
    set({ verificationJustSent: v });
  },
}));

async function applyLogin(session: WebSessionPayload | null) {
  if (!session) throw new Error('Oturum açılamadı. Lütfen tekrar deneyin.');
  if (session.user.role !== 'RESTAURANT') {
    await client.logout().catch(() => {});
    throw new WrongRoleError();
  }
  const { user, restaurant } = await resolve(session);
  useSessionStore.setState({ status: 'authenticated', user, restaurant, mfa: 'none', idleExpiresAt: null, absoluteExpiresAt: null, notice: null, bootstrapError: null });
}

/** Restoran panelin tamamını görebilir mi? (V2: PENDING/REJECTED yalnızca durum ekranı.) */
export function canUsePanel(restaurant: RestaurantSummary | null): boolean {
  return restaurant?.status === 'APPROVED';
}

/** Girişten sonra dönülecek yol; yalnızca panel içi göreli yollar (açık yönlendirme yok). */
export function safeReturnPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  if (raw.startsWith('/giris') || raw.startsWith('/sifre-sifirla') || raw.startsWith('/kayit') || raw.startsWith('/eposta-dogrula')) return null;
  if (raw.startsWith('/admin')) return null; // admin yolları restoran girişinin dönüşü olamaz
  return raw;
}

/** Admin girişinden sonra dönülecek yol: yalnızca `/admin` altı, giriş/2FA ekranları hariç. */
export function safeAdminReturnPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (!raw.startsWith('/admin') || raw.startsWith('//') || raw.includes('\\')) return null;
  if (/^\/admin\/(giris|2fa)/.test(raw)) return null;
  if (raw !== '/admin' && !raw.startsWith('/admin/') && !raw.startsWith('/admin?')) return null;
  return raw;
}

export function isAdmin(user: SessionUser | null): boolean {
  return user?.role === 'ADMIN';
}
