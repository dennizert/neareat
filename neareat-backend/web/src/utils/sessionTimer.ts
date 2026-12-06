/**
 * Admin oturumunun boşta kalma süresi (FAZ2-ANALIZ §3-E, ADR #4: 30 dk boşta / 8 sa mutlak).
 *
 * Sunucu, oturumu uzatan son isteğin zamanını tutar; istemci bunu göremez. Bu yüzden panel
 * kendi tarafında "oturumu uzatan son yanıt" zamanını kaydeder (`recordActivity`) ve bitişe
 * 2 dk kala uyarır. Yoklama istekleri (`noTouch`) sunucuda oturumu uzatmadığı için burada da
 * sayılmaz. Birden çok sekme: son etkinlik `localStorage`'da paylaşılır (gizli bilgi değil,
 * yalnızca zaman damgası) → bir sekmedeki etkinlik diğer sekmenin uyarısını da öteler.
 */

export const ADMIN_IDLE_MS = 30 * 60 * 1000;
export const ADMIN_WARN_BEFORE_MS = 2 * 60 * 1000;
const STORAGE_KEY = 'eatlas_admin_last_activity';

let lastActivity = 0;

export function recordActivity(now = Date.now()): void {
  lastActivity = now;
  try { localStorage.setItem(STORAGE_KEY, String(now)); } catch {}
}

/** Bu sekmedeki ve (varsa) diğer sekmelerdeki en yeni etkinlik. */
export function getLastActivity(): number {
  let shared = 0;
  try { shared = Number(localStorage.getItem(STORAGE_KEY)) || 0; } catch {}
  return Math.max(lastActivity, shared);
}

export function resetActivity(): void {
  lastActivity = 0;
  try { localStorage.removeItem(STORAGE_KEY); } catch {}
}

export type TimeoutPhase = 'active' | 'warning' | 'expired';

/**
 * Saf karar. Boşta bitiş = sunucunun `idleExpiresAt`'i (oturum yanıtından, ≤1 dk eski olabilir)
 * ile istemcinin "son etkinlik + 30 dk" tahmininin GEÇ olanı — oturum sorgusundan sonraki her
 * istek sunucuda da süreyi uzatır. `absoluteDeadline` (8 sa) önce gelirse o kullanılır:
 * o noktada "uzat" işe yaramaz, yine de uyarı gösterilir.
 */
export const SERVER_TOUCH_INTERVAL_MS = 60 * 1000;

export function sessionDeadline(last: number, idleMs = ADMIN_IDLE_MS, absoluteDeadline: number | null = null, serverIdleDeadline: number | null = null): number {
  // Sunucu `lastSeenAt`'i en çok dakikada bir yazar: gerçek bitiş, istemcinin "son istek + 30 dk"
  // tahmininden 60 sn'ye kadar ERKEN olabilir. Bu yüzden istemci tahmini yazma aralığı kadar
  // kısaltılır; sunucunun verdiği `idleExpiresAt` (oturum sorgusu anındaki kesin değer) öncelikli
  // alt sınırdır. Sonuç: sayaç sunucudan geç bitmez, en kötü ihtimalle ≤60 sn erken uyarır.
  const idle = Math.max(last + idleMs - SERVER_TOUCH_INTERVAL_MS, serverIdleDeadline ?? 0);
  return absoluteDeadline != null && absoluteDeadline < idle ? absoluteDeadline : idle;
}

export function timeoutPhase(now: number, deadline: number, warnBeforeMs = ADMIN_WARN_BEFORE_MS): TimeoutPhase {
  if (now >= deadline) return 'expired';
  if (now >= deadline - warnBeforeMs) return 'warning';
  return 'active';
}

/** `1:45` biçiminde kalan süre (ekran okuyucu metni ayrıca yazılır). */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
