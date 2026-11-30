// Admin paneli tipleri (Faz 2). Kaynak: `services/adminService.js`, `controllers/logController.js`,
// `controllers/placeRequestController.js`, `services/metrics.js`, `services/analyticsService.js`
// ve yeni uçlar için FAZ2-ANALIZ.md / #546-#550 sözleşmesi. Yalnızca panelin tükettiği alanlar.
import type { ApprovalStatus, UserRole } from './index';

// ─── 2FA ─────────────────────────────────────────────────────────────────────

/** `enroll/confirm` yanıtı (normalize edilmiş). URI yalnızca bir kez döner. */
export interface MfaEnrollment { otpauthUri: string }
/** `enroll/activate` ve kurtarma kodu yenileme yanıtı. Kodlar yalnızca bir kez döner. */
export interface RecoveryCodes { recoveryCodes: string[] }
/** `login/web/mfa` başarı yanıtı. TOTP ile `remainingRecoveryCodes` gelmeyebilir. */
export interface MfaVerifyResult { usedRecoveryCode: boolean; remainingRecoveryCodes: number | null }

// ─── Metrikler ───────────────────────────────────────────────────────────────

export interface AdminStats {
  totalUsers: number;
  totalRestaurants: number;
  approvedRestaurants: number;
  pendingRestaurants: number;
  totalReviews: number;
  totalFavorites: number;
  totalRecommendations: number;
  /** Arayüzde "Aktif abonelik" diye etiketlenir (ad backend'de korunur). */
  activePremium: number;
  newUsersToday: number;
  newRestaurantsToday: number;
  activeUsersToday: number;
  activeRestaurantsToday: number;
}

export interface MetricBreach { metric: string; value: number; threshold: number }
export interface ExternalProviderUsage { calls: number; costUsd: number }

export interface AdminMetrics {
  requests: { count: number; p50: number; p95: number; p99: number; status: Record<string, number>; errorRate: number };
  redis: { hits: number; misses: number; hitRate: number | null };
  eventLoopLagMs: { mean: number; p95: number } | null;
  external: { day?: string } & Record<string, ExternalProviderUsage | string | undefined>;
  uptimeSec: number;
  db: { activeConnections: number | null };
  alarms: MetricBreach[];
}

export interface FunnelSummary { sinceDays: number; events: { name: string; count: number }[] }

export type AdminJob = 'friend-suggestions' | 'notification-cleanup' | 'season-reset';
export interface JobResult { message: string; [k: string]: unknown }

// ─── Loglar ──────────────────────────────────────────────────────────────────

export interface UserLogRow {
  id: string;
  userId: string | null;
  username: string | null;
  email: string | null;
  page: string | null;
  action: string;
  details: string | null;
  ip: string | null;
  createdAt: string;
}
export interface LogPage { logs: UserLogRow[]; total: number; page: number; limit: number }
export interface LogFilters { email?: string; startDate?: string; endDate?: string; startTime?: string; endTime?: string }

// ─── Restoran başvuruları ────────────────────────────────────────────────────

export type TaxCertificateType = 'image/jpeg' | 'image/png' | 'application/pdf';

export interface AdminRestaurantRow {
  id: string;
  businessName: string;
  ownerName: string;
  taxNumber: string;
  taxOffice: string;
  phone: string;
  contactEmail: string;
  address: string;
  businessCategory: string;
  placeId: string | null;
  placeName: string | null;
  placeAddress: string | null;
  placePhotoUrl?: string | null;
  status: ApprovalStatus;
  rejectionReason: string | null;
  approvedAt: string | null;
  createdAt: string;
  user?: { id: string; email: string; displayName: string } | null;
}
export interface AdminRestaurantDetail extends AdminRestaurantRow {
  hasTaxCertificate: boolean;
  /** #550. Eski kayıtlarda backend içerikten tespit eder; tespit edilemezse `null`. */
  taxCertificateType?: TaxCertificateType | null;
}
export interface RestaurantPage { profiles: AdminRestaurantRow[]; total: number; page: number; limit: number }

// ─── Kullanıcılar ve şikâyetler ──────────────────────────────────────────────

export interface AdminUserRow {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  isSuspended: boolean;
  starCount: number;
  createdAt: string;
  subscription?: { status: string; expiresAt: string | null } | null;
}
export interface UserPage { users: AdminUserRow[]; total: number; page: number }

export type ReportStatus = 'PENDING' | 'RESOLVED' | 'DISMISSED';
export type ReportAction = 'suspend' | 'warn' | 'dismiss';
export interface AdminReport {
  id: string;
  reason: string;
  status: ReportStatus;
  actionTaken: string | null;
  createdAt: string;
  reporter: { id: string; displayName: string; email: string };
  reported: { id: string; displayName: string; email: string; isSuspended: boolean; role: UserRole };
}
export interface ReportPage { reports: AdminReport[]; total: number; page: number; limit: number }

// ─── Yorumlar, yer talepleri, abonelikler ────────────────────────────────────

export interface AdminReview {
  id: string;
  placeId: string;
  rating: number;
  body: string;
  createdAt: string;
  user?: { id: string; displayName: string; email: string } | null;
  reply?: { content: string } | null;
}

export type PlaceRequestStatus = 'PENDING' | 'REVIEWED';
export interface PlaceRequestRow {
  id: string;
  placeId: string;
  placeName: string;
  placeAddress: string | null;
  note: string | null;
  status: PlaceRequestStatus;
  createdAt: string;
  user?: { id: string; displayName: string; email: string } | null;
}
export interface PlaceRequestPage { requests: PlaceRequestRow[]; total: number; page: number; pages: number }

/** #549 satırı (normalize edilmiş). Kart / ödeme token'ı alanı yoktur. */
export interface AdminSubscriptionRow {
  id: string;
  restaurantName: string | null;
  ownerEmail: string | null;
  provider: string | null;
  status: string;
  expiresAt: string | null;
}
export interface SubscriptionPage { items: AdminSubscriptionRow[]; total: number; page: number }

/** `GET /webhooks/google-play/last` → `{ last }` (`subscriptionController.recordRtdn`). */
export interface LastPlayNotification { at: string; type: string; packageName: string | null; count: number }
