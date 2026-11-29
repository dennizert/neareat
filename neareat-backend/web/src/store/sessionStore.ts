/**
 * Oturum durumu. Kaynağı her zaman backend: kalıcı depolama YOK (çerez HttpOnly, CSRF token
 * bellekte). Sayfa yenilenince `bootstrap()` → `GET /api/auth/web/session`.
 */
import { create } from 'zustand';
import * as client from '../api/client';
import type { RestaurantSummary, SessionUser, WebSessionPayload } from '../types';

/**
 * `error`: oturum sorgusu 401 DIŞINDA bir hatayla döndü (429/5xx/ağ). Çerez geçerli olabilir;
 * kullanıcı giriş ekranına atılmaz, "Tekrar dene" ekranı gösterilir.
 */
export type SessionStatus = 'unknown' | 'loading' | 'anonymous' | 'authenticated' | 'error';
/** Giriş ekranında gösterilecek bilgi. */
export type SessionNotice = 'expired' | 'loggedOut' | 'applicationReceived' | 'emailVerified' | null;

interface SessionState {
  status: SessionStatus;
  user: SessionUser | null;
  restaurant: RestaurantSummary | null;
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

/** Web'e yalnızca RESTAURANT girebilir (Faz 1, FAZ1-ANALIZ §4-1). Backend de reddeder; bu ikinci kat. */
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

async function resolve(session: WebSessionPayload | null): Promise<{ user: SessionUser | null; restaurant: RestaurantSummary | null }> {
  if (!session) return { user: null, restaurant: null };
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
  notice: null,
  bootstrapError: null,
  verificationJustSent: false,

  async bootstrap() {
    if (get().status === 'loading') return;
    set({ status: 'loading', bootstrapError: null });
    try {
      const session = await client.fetchSession(); // yalnızca 401 → null
      if (!session || session.user.role !== 'RESTAURANT') {
        set({ status: 'anonymous', user: null, restaurant: null });
        return;
      }
      const { user, restaurant } = await resolve(session);
      set({ status: 'authenticated', user, restaurant });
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
    if (!session || session.user.role !== 'RESTAURANT') {
      set({ status: 'anonymous', user: null, restaurant: null });
      return false;
    }
    const { user, restaurant } = await resolve(session);
    set({ status: 'authenticated', user, restaurant, bootstrapError: null });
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

  async logout() {
    await client.logout();
    set({ status: 'anonymous', user: null, restaurant: null, notice: 'loggedOut', verificationJustSent: false });
  },

  async logoutAll() {
    await client.logoutAll();
    set({ status: 'anonymous', user: null, restaurant: null, notice: 'loggedOut', verificationJustSent: false });
  },

  clear(notice = null) {
    client.setCsrfToken(null);
    set({ status: 'anonymous', user: null, restaurant: null, notice, verificationJustSent: false });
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
  useSessionStore.setState({ status: 'authenticated', user, restaurant, notice: null, bootstrapError: null });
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
  return raw;
}
