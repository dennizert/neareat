import { useEffect, useRef } from 'react';

/**
 * Sekme görünürken `fn`'i `intervalMs`'de bir çağırır; sekme gizliyken (document.visibilityState
 * !== 'visible') durur, tekrar görünür olunca hemen bir kez çağırıp devam eder.
 *
 * Neden: açık ama kullanılmayan bir sekmenin her dakika istek atması, backend'in web oturumu
 * boşta kalma süresini (restoran 72 sa, Faz 2 admin 30 dk) fiilen sonsuza uzatıyordu.
 * Görünür sekmedeki yoklama hâlâ oturuma "dokunur"; yoklama isteğinin `lastSeenAt`'i
 * güncellememesi backend tarafında ayrıca istenmeli (bu hook'un kapsamı dışında).
 */
export function useVisiblePolling(fn: () => void, intervalMs: number) {
  const cb = useRef(fn);
  cb.current = fn;
  useEffect(() => {
    let timer: number | undefined;
    const visible = () => document.visibilityState === 'visible';
    const start = () => {
      if (timer === undefined) timer = window.setInterval(() => cb.current(), intervalMs);
    };
    const stop = () => {
      if (timer !== undefined) { window.clearInterval(timer); timer = undefined; }
    };
    const onVis = () => {
      if (visible()) { cb.current(); start(); } else stop();
    };
    if (visible()) start();
    document.addEventListener('visibilitychange', onVis);
    return () => { stop(); document.removeEventListener('visibilitychange', onVis); };
  }, [intervalMs]);
}
