/**
 * Admin API katmanı — web admin paneli ile backend arasındaki TEK sözleşme noktası (Faz 2).
 *
 * Bütün admin uç yolları, gövde alan adları, hata kodları ve yanıt normalizasyonu bu dosyada
 * toplandı: backend (#546-#550) paralel yazılırken sözleşme farkı çıkarsa yalnızca burası
 * değişir. Ekranlar bu dosyadaki fonksiyonları ve tipleri kullanır, `api`'ye doğrudan gitmez.
 *
 * Kaynaklar:
 *  - ADR-001 §3 (giriş/2FA uçları), FAZ2-ANALIZ.md §2-§4, §8, issue #547-#550.
 *  - Mevcut uçlar: `routes/admin.js`, `routes/logs.js`, `routes/webhooks.js` (gövdeler koddan).
 *
 * DOĞRULANMAMIŞ VARSAYIMLAR (backend birleşince kontrol edilecek — hepsi `ADMIN_CONTRACT`'ta):
 *  - Oturum içi 2FA yeniden kurulumu `enroll/start`'a `{ password }` göndererek başlar
 *    (#548: "oturum içi yeniden kurulum dışında enroll/* → 409").
 *  - Kurtarma kodu yenileme: `POST /admin/login/web/mfa/recovery-codes` `{ code }`.
 *  - Ham levha ucu: `GET /admin/restaurants/:id/certificate/file` (#550 "ham dosya ucu").
 *  - Rozet yoklaması: `GET /admin/restaurants?status=PENDING&limit=1` ve
 *    `GET /admin/reports?status=PENDING&limit=1` → `total` (#547 NO_TOUCH listesine eklenmeli).
 *  - Yanıt alan adları için birkaç olası ad kabul edilir (`normalize*`).
 */
import axios from 'axios';
import api, { fetchSession, getErrorBody, getErrorCode, getStatus } from './client';
import type { WebSessionPayload } from '../types';
import type {
  AdminJob, AdminMetrics, AdminRestaurantDetail, AdminReview, AdminStats, AdminSubscriptionRow,
  AdminUserRow, FunnelSummary, JobResult, LastPlayNotification, LogFilters, LogPage, MfaVerifyResult,
  PlaceRequestPage, PlaceRequestStatus, RecoveryCodes, ReportAction, ReportPage, RestaurantPage, SubscriptionPage,
  UserPage,
} from '../types/admin';
import type { ApprovalStatus, UserRole } from '../types';

export const ADMIN_CONTRACT = {
  // Giriş + 2FA (ADR-001 §3, #548). Hepsi `/api` altında.
  login: '/admin/login/web',
  mfa: '/admin/login/web/mfa',
  enrollStart: '/admin/login/web/mfa/enroll/start',
  enrollConfirm: '/admin/login/web/mfa/enroll/confirm',
  enrollActivate: '/admin/login/web/mfa/enroll/activate',
  regenerateRecovery: '/admin/login/web/mfa/recovery-codes', // VARSAYIM
  // Mevcut uçlar
  stats: '/admin/stats',
  metrics: '/admin/metrics',
  analytics: '/admin/analytics/summary',
  job: (job: AdminJob) => `/admin/jobs/${job}/run`,
  logs: '/logs',
  restaurants: '/admin/restaurants',
  restaurant: (id: string) => `/admin/restaurants/${encodeURIComponent(id)}`,
  approve: (id: string) => `/admin/restaurants/${encodeURIComponent(id)}/approve`,
  reject: (id: string) => `/admin/restaurants/${encodeURIComponent(id)}/reject`,
  users: '/admin/users',
  suspend: (id: string) => `/admin/users/${encodeURIComponent(id)}/suspend`,
  unsuspend: (id: string) => `/admin/users/${encodeURIComponent(id)}/unsuspend`,
  reports: '/admin/reports',
  report: (id: string) => `/admin/reports/${encodeURIComponent(id)}`,
  reviews: '/admin/reviews',
  review: (id: string) => `/admin/reviews/${encodeURIComponent(id)}`,
  placeRequests: '/admin/place-requests',
  placeRequestReview: (id: string) => `/admin/place-requests/${encodeURIComponent(id)}/review`,
  subscriptions: '/admin/subscriptions', // #549
  /** `/api` DIŞINDA (webhooks router'ı). Aynı origin. */
  lastPlayNotification: '/webhooks/google-play/last',
} as const;

/**
 * #550 ham levha ucu — tarayıcı `<img>`/`<iframe>`/indirme bağlantısında DOĞRUDAN kullanır
 * (aynı origin, çerez otomatik gider). Levha hiçbir zaman data URL olarak DOM'a konmaz.
 */
export function taxCertificateFileUrl(restaurantId: string): string {
  return `/api/admin/restaurants/${encodeURIComponent(restaurantId)}/certificate/file`; // VARSAYIM
}

// ─── Hata sınıflandırma ──────────────────────────────────────────────────────

export type MfaErrorKind = 'invalid' | 'expired' | 'locked' | 'sessionGone' | 'unavailable' | 'conflict' | 'network' | 'unknown';

/**
 * 2FA adımlarındaki hata → ekran durumu (FAZ2-ANALIZ §4-7/8, §8):
 * 401 = oturum silindi (5 hatalı deneme / boşta) → baştan giriş; 429 = hesap kilidi;
 * 400 = yanlış/süresi geçmiş kod; 409 = 2FA zaten etkin; 503 = kod gönderilemedi / 2FA kapalı.
 */
export function classifyMfaError(err: unknown): MfaErrorKind {
  if (axios.isAxiosError(err) && !err.response) return 'network';
  const status = getStatus(err);
  const code = (getErrorCode(err) ?? '').toUpperCase();
  if (status === 401) return 'sessionGone';
  if (status === 429) return 'locked';
  if (status === 409) return 'conflict';
  if (status === 503) return 'unavailable';
  if (status === 400 || status === 403) return /EXPIRED/.test(code) ? 'expired' : 'invalid';
  return 'unknown';
}

export function mfaErrorMessage(kind: MfaErrorKind, err?: unknown): string {
  switch (kind) {
    case 'invalid': return 'Kod hatalı. Lütfen tekrar deneyin.';
    case 'expired': return 'Kodun süresi dolmuş. Yeni kod isteyin.';
    case 'locked': return 'Çok fazla hatalı deneme yapıldı. Güvenliğiniz için 15 dakika sonra tekrar deneyin.';
    case 'sessionGone': return 'Çok fazla hatalı deneme ya da oturum süresi doldu. Baştan giriş yapın.';
    case 'unavailable': {
      const b = getErrorBody(err);
      return typeof b?.error === 'string' && b.error ? b.error : 'İşlem şu anda yapılamıyor. Lütfen biraz sonra tekrar deneyin.';
    }
    case 'conflict': return 'İki adımlı doğrulama zaten etkin.';
    case 'network': return 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edip tekrar deneyin.';
    default: return 'Doğrulama yapılamadı. Lütfen tekrar deneyin.';
  }
}

// ─── Normalizasyon (alan adı farklarına dayanıklı) ───────────────────────────

function pick<T>(obj: unknown, keys: string[]): T | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    const v = (obj as Record<string, unknown>)[k];
    if (v !== undefined && v !== null) return v as T;
  }
  return undefined;
}

export function normalizeOtpauthUri(data: unknown): string | null {
  const v = pick<string>(data, ['otpauthUri', 'otpauthUrl', 'otpauth', 'uri', 'url']);
  return typeof v === 'string' && v.startsWith('otpauth://') ? v : null;
}

export function normalizeRecoveryCodes(data: unknown): string[] {
  const v = pick<unknown>(data, ['recoveryCodes', 'codes']);
  return Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string' && c.length > 0) : [];
}

export function normalizeMfaResult(data: unknown, usedRecoveryCode: boolean): MfaVerifyResult {
  const n = pick<number>(data, ['remainingRecoveryCodes', 'recoveryCodesRemaining', 'remaining']);
  return { usedRecoveryCode, remainingRecoveryCodes: typeof n === 'number' ? n : null };
}

export function normalizeSubscriptionRow(raw: Record<string, unknown>, i: number): AdminSubscriptionRow {
  const restaurant = (raw.restaurant ?? raw.restaurantProfile) as Record<string, unknown> | undefined;
  const user = (raw.user ?? raw.owner) as Record<string, unknown> | undefined;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    id: str(raw.id) ?? String(i),
    restaurantName: str(raw.restaurantName) ?? str(raw.businessName) ?? str(restaurant?.businessName) ?? str(restaurant?.displayName),
    ownerEmail: str(raw.ownerEmail) ?? str(raw.email) ?? str(user?.email),
    provider: str(raw.provider),
    status: str(raw.status) ?? 'unknown',
    expiresAt: str(raw.expiresAt),
  };
}

/** 2FA ekranlarında kullanıcıdan gelen kodun temizliği (boşluk/tire). Sunucu da temizler. */
export function cleanTotp(v: string): string {
  return v.replace(/\D/g, '').slice(0, 6);
}

// ─── Giriş ve 2FA ────────────────────────────────────────────────────────────

/** `POST /api/admin/login/web` (204 + yeni çerez) → oturum (mfa: 'enroll' | 'required'). */
export async function loginAdminWeb(email: string, password: string): Promise<WebSessionPayload | null> {
  await api.post(ADMIN_CONTRACT.login, { email, password });
  return fetchSession();
}

/** TOTP ya da kurtarma kodu. Başarıda oturum kimliği yenilenir → CSRF token'ı yeniden çekilir. */
export async function verifyMfa(input: { code: string } | { recoveryCode: string }): Promise<MfaVerifyResult> {
  const { data } = await api.post(ADMIN_CONTRACT.mfa, input);
  await fetchSession();
  return normalizeMfaResult(data, 'recoveryCode' in input);
}

/** İlk kayıt: gövdesiz. Oturum içi yeniden kurulum: `{ password }` (VARSAYIM). */
export async function startEnrollment(password?: string): Promise<void> {
  await api.post(ADMIN_CONTRACT.enrollStart, password ? { password } : {});
}

/** E-posta kodu → otpauth URI'si (YALNIZCA BİR KEZ döner; saklanmaz, yalnız bellekte). */
export async function confirmEnrollment(emailCode: string): Promise<string> {
  const { data } = await api.post(ADMIN_CONTRACT.enrollConfirm, { emailCode });
  const uri = normalizeOtpauthUri(data);
  if (!uri) throw new Error('Doğrulama bağlantısı alınamadı. Kaydı baştan başlatın.');
  return uri;
}

/** İlk TOTP → 2FA etkin, oturum kimliği yenilenir, 10 kurtarma kodu BİR KEZ döner. */
export async function activateEnrollment(code: string): Promise<RecoveryCodes> {
  const { data } = await api.post(ADMIN_CONTRACT.enrollActivate, { code });
  await fetchSession();
  return { recoveryCodes: normalizeRecoveryCodes(data) };
}

export async function regenerateRecoveryCodes(code: string): Promise<RecoveryCodes> {
  const { data } = await api.post(ADMIN_CONTRACT.regenerateRecovery, { code });
  return { recoveryCodes: normalizeRecoveryCodes(data) };
}

// ─── Metrikler, joblar, loglar (#552) ────────────────────────────────────────

export async function getStats(): Promise<AdminStats> {
  const { data } = await api.get<AdminStats>(ADMIN_CONTRACT.stats);
  return data;
}

export async function getMetrics(): Promise<AdminMetrics> {
  const { data } = await api.get<AdminMetrics>(ADMIN_CONTRACT.metrics);
  return { ...data, alarms: Array.isArray(data?.alarms) ? data.alarms : [] };
}

export async function getFunnelSummary(days = 7): Promise<FunnelSummary> {
  const { data } = await api.get<FunnelSummary>(ADMIN_CONTRACT.analytics, { params: { days } });
  return { sinceDays: data?.sinceDays ?? days, events: Array.isArray(data?.events) ? data.events : [] };
}

export async function runJob(job: AdminJob): Promise<JobResult> {
  // Job'lar uzun sürebilir (tüm kullanıcılar için öneri hesabı).
  const { data } = await api.post<JobResult>(ADMIN_CONTRACT.job(job), undefined, { timeout: 120000 });
  return data;
}

export const LOG_PAGE_SIZE = 50;

export async function getLogs(filters: LogFilters, page = 1): Promise<LogPage> {
  const params: Record<string, string | number> = { page, limit: LOG_PAGE_SIZE };
  for (const [k, v] of Object.entries(filters)) if (v) params[k] = v;
  const { data } = await api.get<LogPage>(ADMIN_CONTRACT.logs, { params });
  return { logs: data?.logs ?? [], total: data?.total ?? 0, page: data?.page ?? page, limit: data?.limit ?? LOG_PAGE_SIZE };
}

// ─── Restoran başvuruları (#553) ─────────────────────────────────────────────

export const RESTAURANT_PAGE_SIZE = 20;

export async function getRestaurantApplications(status: ApprovalStatus, page = 1): Promise<RestaurantPage> {
  const { data } = await api.get<RestaurantPage>(ADMIN_CONTRACT.restaurants, { params: { status, page, limit: RESTAURANT_PAGE_SIZE } });
  return { profiles: data?.profiles ?? [], total: data?.total ?? 0, page: data?.page ?? page, limit: data?.limit ?? RESTAURANT_PAGE_SIZE };
}

export async function getRestaurantApplication(id: string): Promise<AdminRestaurantDetail> {
  const { data } = await api.get<AdminRestaurantDetail>(ADMIN_CONTRACT.restaurant(id));
  return data;
}

export async function approveRestaurant(id: string): Promise<void> {
  await api.post(ADMIN_CONTRACT.approve(id));
}

export async function rejectRestaurant(id: string, rejectionReason: string): Promise<void> {
  await api.post(ADMIN_CONTRACT.reject(id), { rejectionReason });
}

// ─── Kullanıcılar ve şikâyetler (#554) ───────────────────────────────────────

export const USER_PAGE_SIZE = 30;

/** Backend `role` filtresini zorunlu uygular (varsayılan USER) — "Tümü" seçeneği yoktur. */
export async function getUsers(q: { search?: string; role: UserRole; page?: number }): Promise<UserPage> {
  const params: Record<string, string | number> = { role: q.role, page: q.page ?? 1, limit: USER_PAGE_SIZE };
  if (q.search) params.search = q.search;
  const { data } = await api.get<UserPage>(ADMIN_CONTRACT.users, { params });
  return { users: data?.users ?? [], total: data?.total ?? 0, page: data?.page ?? q.page ?? 1 };
}

export async function suspendUser(id: string): Promise<Pick<AdminUserRow, 'id' | 'isSuspended'>> {
  const { data } = await api.post(ADMIN_CONTRACT.suspend(id));
  return { id, isSuspended: data?.isSuspended ?? true };
}

export async function unsuspendUser(id: string): Promise<Pick<AdminUserRow, 'id' | 'isSuspended'>> {
  const { data } = await api.post(ADMIN_CONTRACT.unsuspend(id));
  return { id, isSuspended: data?.isSuspended ?? false };
}

export const REPORT_PAGE_SIZE = 20;

export async function getReports(status: 'PENDING' | 'ALL', page = 1): Promise<ReportPage> {
  const { data } = await api.get<ReportPage>(ADMIN_CONTRACT.reports, { params: { status, page, limit: REPORT_PAGE_SIZE } });
  return { reports: data?.reports ?? [], total: data?.total ?? 0, page: data?.page ?? page, limit: data?.limit ?? REPORT_PAGE_SIZE };
}

export async function handleReport(id: string, action: ReportAction, actionNote?: string): Promise<{ message: string }> {
  const body: { action: ReportAction; actionNote?: string } = { action };
  if (actionNote && actionNote.trim()) body.actionNote = actionNote.trim();
  const { data } = await api.put(ADMIN_CONTRACT.report(id), body);
  return { message: typeof data?.message === 'string' ? data.message : 'Şikâyet işlemi tamamlandı.' };
}

// ─── Yorumlar, yer talepleri, abonelikler (#555) ─────────────────────────────

export async function getRecentReviews(): Promise<AdminReview[]> {
  const { data } = await api.get<AdminReview[]>(ADMIN_CONTRACT.reviews);
  return Array.isArray(data) ? data : [];
}

export async function deleteReview(id: string): Promise<void> {
  await api.delete(ADMIN_CONTRACT.review(id));
}

export async function getPlaceRequests(status: PlaceRequestStatus | 'ALL', page = 1): Promise<PlaceRequestPage> {
  const params: Record<string, string | number> = { page };
  if (status !== 'ALL') params.status = status;
  const { data } = await api.get<PlaceRequestPage>(ADMIN_CONTRACT.placeRequests, { params });
  return { requests: data?.requests ?? [], total: data?.total ?? 0, page: data?.page ?? page, pages: data?.pages ?? 1 };
}

export async function markPlaceRequestReviewed(id: string): Promise<void> {
  await api.patch(ADMIN_CONTRACT.placeRequestReview(id));
}

/** #549 sayfa boyutu belirtilmedi — VARSAYIM 20 (yalnızca "x-y / toplam" metni için). */
export const SUBSCRIPTION_PAGE_SIZE = 20;

export async function getSubscriptions(q: { status?: string; page?: number }): Promise<SubscriptionPage> {
  const params: Record<string, string | number> = { page: q.page ?? 1 };
  if (q.status) params.status = q.status;
  const { data } = await api.get(ADMIN_CONTRACT.subscriptions, { params });
  const items = Array.isArray(data?.items) ? data.items : [];
  return {
    items: items.map((r: Record<string, unknown>, i: number) => normalizeSubscriptionRow(r, i)),
    total: typeof data?.total === 'number' ? data.total : items.length,
    page: typeof data?.page === 'number' ? data.page : q.page ?? 1,
  };
}

export async function getLastPlayNotification(): Promise<LastPlayNotification | null> {
  const { data } = await api.get<{ last: LastPlayNotification | null }>(ADMIN_CONTRACT.lastPlayNotification, { baseURL: '' });
  return data?.last ?? null;
}

// ─── Rozet yoklaması (oturumu UZATMAZ — #547 NO_TOUCH listesi) ───────────────

export async function getPendingApplicationCount(): Promise<number> {
  const { data } = await api.get<RestaurantPage>(ADMIN_CONTRACT.restaurants, { params: { status: 'PENDING', page: 1, limit: 1 }, noTouch: true });
  return data?.total ?? 0;
}

export async function getPendingReportCount(): Promise<number> {
  const { data } = await api.get<ReportPage>(ADMIN_CONTRACT.reports, { params: { status: 'PENDING', page: 1, limit: 1 }, noTouch: true });
  return data?.total ?? 0;
}

