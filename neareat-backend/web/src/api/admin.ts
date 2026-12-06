/**
 * Admin API katmanı — web admin paneli ile backend arasındaki TEK sözleşme noktası (Faz 2).
 *
 * Bütün admin uç yolları, gövde alan adları ve hata kodları bu dosyada toplandı; sözleşme
 * değişirse yalnızca burası değişir. Ekranlar bu dosyadaki fonksiyonları kullanır.
 *
 * Kaynak: PR #558 (`routes/admin.js`, `controllers/adminWebAuthController.js`,
 * `services/adminWebAuthService.js`, `services/adminMfaService.js`), ADR-001 §3, FAZ2-ANALIZ.
 * Hata ayrımı `code` alanına göre yapılır; statü tek başına yetmez (ör. 429 hem e-posta kodu
 * gönderim sınırı hem hesap kilidi olabilir).
 */
import axios from 'axios';
import api, { fetchSession, getErrorBody, getErrorCode, getStatus } from './client';
import type { WebSessionPayload } from '../types';
import type {
  AdminJob, AdminMetrics, AdminRestaurantDetail, AdminReview, AdminStats, AdminSubscriptionRow,
  AdminUserRow, BadgeCounts, EnrollmentActivation, FunnelSummary, JobResult, LastPlayNotification, LogFilters, LogPage,
  MfaEnrollment, MfaSummary, MfaVerifyResult, PlaceRequestPage, PlaceRequestStatus, RecoveryCodes, ReportAction, ReportPage,
  RestaurantPage, SubscriptionPage, UserPage,
} from '../types/admin';
import type { ApprovalStatus, UserRole } from '../types';

export const ADMIN_CONTRACT = {
  // Giriş + 2FA (#548)
  login: '/admin/login/web',
  mfa: '/admin/login/web/mfa',
  enrollStart: '/admin/login/web/mfa/enroll/start',
  enrollConfirm: '/admin/login/web/mfa/enroll/confirm',
  enrollActivate: '/admin/login/web/mfa/enroll/activate',
  regenerateRecovery: '/admin/login/web/mfa/recovery-codes',
  mfaSummary: '/admin/mfa',
  badgeCounts: '/admin/badge-counts',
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
  subscriptions: '/admin/subscriptions',
  /** `/api` DIŞINDA (webhooks router'ı). Aynı origin. */
  lastPlayNotification: '/webhooks/google-play/last',
} as const;

/**
 * #550 ham levha ucu — tarayıcı `<img>`/`<iframe>`/bağlantıda DOĞRUDAN kullanır (aynı origin,
 * çerez otomatik gider; panel CSP'sinde `frame-src 'self'`). Levha asla data URL olarak DOM'a
 * konmaz. `download` → `?download=1` (sunucu `Content-Disposition: attachment` verir).
 */
export function taxCertificateFileUrl(restaurantId: string, download = false): string {
  return `/api/admin/restaurants/${encodeURIComponent(restaurantId)}/certificate/file${download ? '?download=1' : ''}`;
}

// ─── Hata sınıflandırma (PR #558 kodları) ────────────────────────────────────

export type MfaErrorKind =
  | 'codeInvalid'        // 400 MFA_CODE_INVALID (+attemptsRemaining) / EMAIL_CODE_INVALID (süresi geçmiş dahil)
  | 'passwordInvalid'    // 400 PASSWORD_INVALID
  | 'passwordRequired'   // PASSWORD_REQUIRED (doğrulanmış oturumda şifresiz enroll/start; sayaç artmaz)
  | 'enrollNotStarted'   // 400 MFA_ENROLL_NOT_STARTED
  | 'throttled'          // 429 EMAIL_THROTTLED
  | 'locked'             // 429 ACCOUNT_LOCKED (ya da kodsuz 429)
  | 'sessionGone'        // 401 WEB_SESSION_INVALID (5. hatalı deneme / boşta)
  | 'sendFailed'         // 503 EMAIL_SEND_FAILED
  | 'notConfigured'      // 503 MFA_NOT_CONFIGURED
  | 'secretUnreadable'   // 503 MFA_SECRET_UNREADABLE
  | 'alreadyEnabled'     // 409 MFA_ALREADY_ENABLED
  | 'enrollRequired'     // 409 MFA_ENROLL_REQUIRED
  | 'mfaRequired'        // 403 MFA_REQUIRED
  | 'network'
  | 'unknown';

export interface MfaError { kind: MfaErrorKind; message: string; attemptsRemaining: number | null }

const CODE_KIND: Record<string, MfaErrorKind> = {
  MFA_CODE_INVALID: 'codeInvalid',
  EMAIL_CODE_INVALID: 'codeInvalid',
  PASSWORD_INVALID: 'passwordInvalid',
  PASSWORD_REQUIRED: 'passwordRequired',
  MFA_ENROLL_NOT_STARTED: 'enrollNotStarted',
  EMAIL_THROTTLED: 'throttled',
  ACCOUNT_LOCKED: 'locked',
  WEB_SESSION_INVALID: 'sessionGone',
  EMAIL_SEND_FAILED: 'sendFailed',
  MFA_NOT_CONFIGURED: 'notConfigured',
  MFA_SECRET_UNREADABLE: 'secretUnreadable',
  MFA_ALREADY_ENABLED: 'alreadyEnabled',
  MFA_ENROLL_REQUIRED: 'enrollRequired',
  MFA_REQUIRED: 'mfaRequired',
};

const FALLBACK_MESSAGE: Record<MfaErrorKind, string> = {
  codeInvalid: 'Kod hatalı. Lütfen tekrar deneyin.',
  passwordInvalid: 'Şifre hatalı.',
  passwordRequired: 'İki adımlı doğrulama zaten etkin. Yeniden kurmak için Hesap güvenliği sayfasını kullanın.',
  enrollNotStarted: 'Kurulum başlatılmamış ya da süresi dolmuş. Yeni kod isteyin.',
  throttled: 'Çok fazla kod istendi. Lütfen bir süre sonra tekrar deneyin.',
  locked: 'Çok fazla hatalı deneme yapıldı. Güvenliğiniz için 15 dakika sonra tekrar deneyin.',
  sessionGone: 'Çok fazla hatalı deneme ya da oturum süresi doldu. Baştan giriş yapın.',
  sendFailed: 'Doğrulama kodu gönderilemedi. Lütfen birkaç dakika sonra tekrar deneyin.',
  notConfigured: 'İki adımlı doğrulama sunucuda yapılandırılmamış. Sistem yöneticisiyle iletişime geçin.',
  secretUnreadable: 'İki adımlı doğrulama şu anda doğrulanamıyor. Kurtarma kodunuzla giriş yapın ya da sistem yöneticisiyle iletişime geçin.',
  alreadyEnabled: 'İki adımlı doğrulama zaten etkin.',
  enrollRequired: 'Önce iki adımlı doğrulamayı kurmanız gerekiyor.',
  mfaRequired: 'İki adımlı doğrulama gerekiyor.',
  network: 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edip tekrar deneyin.',
  unknown: 'Doğrulama yapılamadı. Lütfen tekrar deneyin.',
};

/** 2FA adımlarındaki hatayı `code`'a göre ekran durumuna çevirir; sunucunun Türkçe metni önceliklidir. */
export function classifyMfaError(err: unknown): MfaError {
  if (axios.isAxiosError(err) && !err.response) return { kind: 'network', message: FALLBACK_MESSAGE.network, attemptsRemaining: null };
  const status = getStatus(err);
  const body = getErrorBody(err);
  const code = getErrorCode(err) ?? '';
  let kind: MfaErrorKind = CODE_KIND[code] ?? 'unknown';
  if (kind === 'unknown') {
    if (status === 401) kind = 'sessionGone';
    else if (status === 429) kind = 'locked';
  }
  const attempts = typeof body?.attemptsRemaining === 'number' ? body.attemptsRemaining : null;
  const server = typeof body?.error === 'string' && body.error ? body.error : null;
  let message = server ?? FALLBACK_MESSAGE[kind];
  if (kind === 'codeInvalid' && attempts != null) message += ` Kalan deneme hakkı: ${attempts}.`;
  return { kind, message, attemptsRemaining: attempts };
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

/**
 * POST başarılı olduktan sonra oturumu (yeni CSRF) yeniden çeker; bu ikinci adımın hatası
 * POST'un sonucunu YUTMAZ. Sunucu işlemi zaten yaptı (kod tüketildi / 2FA etkinleşti):
 * hata fırlatılsaydı kullanıcı tek gösterimlik kurtarma kodlarını kaybeder ya da ikinci bir
 * kurtarma kodunu boşa harcardı. CSRF token'ı bir sonraki yazma isteğinde istemcinin
 * CSRF yeniden deneme mekanizmasıyla tazelenir.
 */
async function refreshSessionQuietly(): Promise<boolean> {
  try {
    return (await fetchSession()) !== null;
  } catch {
    return false;
  }
}

/**
 * TOTP → 204; kurtarma kodu → 200 `{ recoveryCodesRemaining }`. İkisinde de oturum kimliği
 * yenilenir (yeni çerez + yeni CSRF) → oturum yeniden çekilir (hatası sonucu engellemez).
 */
export async function verifyMfa(input: { code: string } | { recoveryCode: string }): Promise<MfaVerifyResult> {
  const { data } = await api.post(ADMIN_CONTRACT.mfa, input);
  const n = data && typeof data.recoveryCodesRemaining === 'number' ? data.recoveryCodesRemaining : null;
  const sessionRefreshed = await refreshSessionQuietly();
  return { usedRecoveryCode: 'recoveryCode' in input, recoveryCodesRemaining: n, sessionRefreshed };
}

/** İlk kayıt: gövdesiz. Oturum içi yeniden kurulum: `{ password }`. → `{ expiresInSeconds }` (600). */
export async function startEnrollment(password?: string): Promise<{ expiresInSeconds: number }> {
  const { data } = await api.post(ADMIN_CONTRACT.enrollStart, password ? { password } : {});
  return { expiresInSeconds: typeof data?.expiresInSeconds === 'number' ? data.expiresInSeconds : 600 };
}

/** E-posta kodu → `{ otpauthUri, manualEntryKey }` (YALNIZCA BİR KEZ; saklanmaz, yalnız bellekte). */
export async function confirmEnrollment(emailCode: string): Promise<MfaEnrollment> {
  const { data } = await api.post(ADMIN_CONTRACT.enrollConfirm, { emailCode });
  if (typeof data?.otpauthUri !== 'string' || !data.otpauthUri.startsWith('otpauth://')) {
    throw new Error('Doğrulama bağlantısı alınamadı. Kaydı baştan başlatın.');
  }
  return { otpauthUri: data.otpauthUri, manualEntryKey: typeof data.manualEntryKey === 'string' ? data.manualEntryKey : null };
}

/**
 * İlk TOTP → etkinleşir, oturum kimliği yenilenir. İlk kayıtta 10 kurtarma kodu BİR KEZ döner;
 * yeniden kurulumda `recoveryCodes: []` (mevcut kodlar geçerli kalır) + `otherSessionsRevoked`.
 */
export async function activateEnrollment(code: string): Promise<EnrollmentActivation> {
  const { data } = await api.post(ADMIN_CONTRACT.enrollActivate, { code });
  const recoveryCodes: string[] = Array.isArray(data?.recoveryCodes) ? data.recoveryCodes : [];
  const otherSessionsRevoked = data?.otherSessionsRevoked === true;
  const sessionRefreshed = await refreshSessionQuietly();
  return { recoveryCodes, otherSessionsRevoked, sessionRefreshed };
}

/** `GET /api/admin/mfa` → `{ enabled, enabledAt, recoveryCodesRemaining }` (kalan kod sayısı). */
export async function getMfaSummary(): Promise<MfaSummary> {
  const { data } = await api.get<MfaSummary>(ADMIN_CONTRACT.mfaSummary);
  return { enabled: !!data?.enabled, enabledAt: data?.enabledAt ?? null, recoveryCodesRemaining: data?.recoveryCodesRemaining ?? 0 };
}

export async function regenerateRecoveryCodes(code: string): Promise<RecoveryCodes> {
  const { data } = await api.post(ADMIN_CONTRACT.regenerateRecovery, { code });
  return { recoveryCodes: Array.isArray(data?.recoveryCodes) ? data.recoveryCodes : [] };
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

/** `role=ALL` → rol filtresi yok (#558); parametre verilmezse backend USER varsayar. */
export async function getUsers(q: { search?: string; role: UserRole | 'ALL'; page?: number }): Promise<UserPage> {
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

/** `GET /admin/subscriptions` sayfa boyutu (#558). */
export const SUBSCRIPTION_PAGE_SIZE = 20;

export async function getSubscriptions(q: { status?: string; page?: number }): Promise<SubscriptionPage> {
  const params: Record<string, string | number> = { page: q.page ?? 1 };
  if (q.status) params.status = q.status;
  const { data } = await api.get<SubscriptionPage>(ADMIN_CONTRACT.subscriptions, { params });
  return {
    items: Array.isArray(data?.items) ? (data.items as AdminSubscriptionRow[]) : [],
    total: data?.total ?? 0,
    page: data?.page ?? q.page ?? 1,
  };
}

export async function getLastPlayNotification(): Promise<LastPlayNotification | null> {
  const { data } = await api.get<{ last: LastPlayNotification | null }>(ADMIN_CONTRACT.lastPlayNotification, { baseURL: '' });
  return data?.last ?? null;
}

// ─── Rozet yoklaması (oturumu UZATMAZ — NO_TOUCH `GET /api/admin/badge-counts`) ─

export async function getBadgeCounts(): Promise<BadgeCounts> {
  const { data } = await api.get<BadgeCounts>(ADMIN_CONTRACT.badgeCounts, { noTouch: true });
  return {
    pendingRestaurants: data?.pendingRestaurants ?? 0,
    pendingReports: data?.pendingReports ?? 0,
    pendingPlaceRequests: data?.pendingPlaceRequests ?? 0,
  };
}
