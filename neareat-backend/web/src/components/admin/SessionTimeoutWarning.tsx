import { useEffect, useState } from 'react';
import { Alert } from '../Feedback';
import { Button } from '../Button';
import { useSessionStore } from '../../store/sessionStore';
import {
  ADMIN_IDLE_MS, formatRemaining, getLastActivity, recordActivity, sessionDeadline, timeoutPhase, type TimeoutPhase,
} from '../../utils/sessionTimer';

const TICK_MS = 1000;

/**
 * Admin oturumu bitişine 2 dk kala uyarı + "Oturumu uzat" (FAZ2-ANALIZ §3-E). Süre dolunca
 * yerel oturum düşer, `RequireAdmin` girişe (`donus` ile) götürür. Sayaç yalnızca istemci
 * saatine bakar; sunucuya istek atmaz (atsaydı oturumu uzatırdı).
 */
export function SessionTimeoutWarning({ idleMs = ADMIN_IDLE_MS }: { idleMs?: number }) {
  const absolute = useSessionStore((s) => s.absoluteExpiresAt);
  const serverIdle = useSessionStore((s) => s.idleExpiresAt);
  const refresh = useSessionStore((s) => s.refresh);
  const clear = useSessionStore((s) => s.clear);
  const [now, setNow] = useState(() => {
    // İlk çizimde etkinlik yoksa (ör. depolama kapalı) şimdiyi başlangıç say: aksi halde
    // son etkinlik 0 sayılır ve oturum anında "doldu" görünür.
    if (!getLastActivity()) recordActivity();
    return Date.now();
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(t);
  }, []);

  const deadline = sessionDeadline(getLastActivity(), idleMs, absolute, serverIdle);
  const phase: TimeoutPhase = timeoutPhase(now, deadline);
  const absoluteSoon = absolute != null && deadline === absolute;

  useEffect(() => {
    if (phase === 'expired') clear('expired');
  }, [phase, clear]);

  async function extend() {
    if (busy) return;
    setBusy(true);
    try {
      // `GET /auth/web/session` oturumu uzatır (#558) ve yeni `idleExpiresAt`'i döner.
      const ok = await refresh();
      if (!ok) clear('expired');
      else setNow(Date.now());
    } catch {
      // Ağ hatası: uyarı kalır, kullanıcı tekrar dener.
    } finally {
      setBusy(false);
    }
  }

  if (phase !== 'warning') return null;
  const remaining = formatRemaining(deadline - now);
  return (
    <div className="session-warning">
      <Alert
        tone="warning"
        icon="clock"
        title="Oturumunuz birazdan sona erecek."
        action={absoluteSoon ? undefined : <Button size="sm" variant="primary" loading={busy} onClick={extend}>Oturumu uzat</Button>}
      >
        <span aria-hidden="true">Kalan süre: <span className="num">{remaining}</span>. </span>
        {absoluteSoon
          ? 'Yönetici oturumu en fazla 8 saat açık kalabilir. Kaydedilmemiş işinizi tamamlayın; ardından tekrar giriş yapmanız gerekecek.'
          : 'Güvenliğiniz için yönetici oturumu 30 dakika işlem yapılmayınca kapanır.'}
      </Alert>
    </div>
  );
}
