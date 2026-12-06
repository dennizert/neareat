// Admin ekranlarının Türkçe etiketleri. Arayüzde "premium" kelimesi geçmez (#552/#555).
import type { UserRole } from '../types';

export const ROLE_LABELS: Record<UserRole, string> = { USER: 'Kullanıcı', RESTAURANT: 'Restoran', ADMIN: 'Admin' };

/** Backend eşikleri (`utils/stars.getLevel`): L1 0–49 · L2 50–99 · L3 100–149 · L4 150–249 · L5 250+. */
export function levelForStars(stars: number | null | undefined): number {
  const s = stars ?? 0;
  if (s >= 250) return 5;
  if (s >= 150) return 4;
  if (s >= 100) return 3;
  if (s >= 50) return 2;
  return 1;
}

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

/** Abonelik durumu (#555 kabul kriteri). Bilinmeyen değer olduğu gibi gösterilir. */
export const SUBSCRIPTION_STATUS: Record<string, { label: string; tone: Tone }> = {
  trial: { label: 'Deneme', tone: 'info' },
  active: { label: 'Aktif', tone: 'success' },
  cancelled: { label: 'İptal (dönem sonuna kadar)', tone: 'warning' },
  expired: { label: 'Süresi doldu', tone: 'neutral' },
};
export function subscriptionStatus(s: string | null | undefined): { label: string; tone: Tone } {
  if (!s) return { label: '—', tone: 'neutral' };
  return SUBSCRIPTION_STATUS[s.toLowerCase()] ?? { label: s, tone: 'neutral' };
}

/** Sağlayıcı (#549: `storeTransactionId` doluysa Google Play, değilse iç/deneme; Faz 3 iyzico). */
export function providerLabel(p: string | null | undefined): string {
  switch ((p ?? '').toUpperCase()) {
    case 'GOOGLE_PLAY': case 'PLAY': case 'GOOGLE': return 'Google Play';
    case 'APP_STORE': case 'APPLE': return 'App Store';
    case 'IYZICO': return 'iyzico';
    case 'INTERNAL': case 'TRIAL': case 'INTERNAL_TRIAL': return 'İç / deneme';
    case '': return '—';
    default: return p as string;
  }
}

export const REPORT_STATUS: Record<string, { label: string; tone: Tone }> = {
  PENDING: { label: 'Bekliyor', tone: 'warning' },
  RESOLVED: { label: 'Çözüldü', tone: 'success' },
  DISMISSED: { label: 'Geçersiz sayıldı', tone: 'neutral' },
};
