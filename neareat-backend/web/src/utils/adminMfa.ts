/**
 * 2FA ekran yardımcıları (#551). Kurtarma kodları YALNIZCA bellekte tutulur ve bir kez
 * gösterilir; hiçbir yerde saklanmaz. `sessionStorage`'a yalnızca "kodlar gösterildi ama
 * kullanıcı kaydettiğini onaylamadı" bayrağı yazılır (gizli bilgi değil) → sayfa yenilenirse
 * ekran kodların bir daha gösterilmeyeceğini ve Hesap güvenliği'ne yönlendirmeyi söyler.
 */
const PENDING_KEY = 'eatlas_admin_codes_unconfirmed';

export function markCodesPending(): void {
  try { sessionStorage.setItem(PENDING_KEY, '1'); } catch {}
}
export function clearCodesPending(): void {
  try { sessionStorage.removeItem(PENDING_KEY); } catch {}
}
export function hasCodesPending(): boolean {
  try { return sessionStorage.getItem(PENDING_KEY) === '1'; } catch { return false; }
}

/** İndirilecek `.txt` içeriği. */
export function recoveryCodesText(codes: string[], account: string | null | undefined, now = new Date()): string {
  return [
    'Eatlas yönetici paneli — 2FA kurtarma kodları',
    account ? `Hesap: ${account}` : null,
    `Oluşturulma: ${now.toISOString().slice(0, 10)}`,
    '',
    'Her kod yalnızca bir kez kullanılabilir. Bu dosyayı güvenli bir yerde saklayın.',
    '',
    ...codes,
    '',
  ].filter((l) => l !== null).join('\n');
}

/** Tarayıcıda dosya indirir (ağ isteği yok: Blob → object URL). */
export function downloadTextFile(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Kalan kurtarma kodu ≤3 ise kalıcı uyarı (FAZ2-ANALIZ §3-B.4). */
export const LOW_RECOVERY_THRESHOLD = 3;
const LOW_KEY = 'eatlas_admin_recovery_remaining';

export function setRemainingRecoveryCodes(n: number | null): void {
  try {
    if (n == null) sessionStorage.removeItem(LOW_KEY);
    else sessionStorage.setItem(LOW_KEY, String(n));
  } catch {}
}
export function getRemainingRecoveryCodes(): number | null {
  try {
    const v = sessionStorage.getItem(LOW_KEY);
    return v == null ? null : Number(v);
  } catch { return null; }
}
export function isLowRecovery(n: number | null): boolean {
  return n != null && n <= LOW_RECOVERY_THRESHOLD;
}
