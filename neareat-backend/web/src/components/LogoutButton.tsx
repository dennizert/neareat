import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from './Button';
import { Alert } from './Feedback';
import { useSessionStore } from '../store/sessionStore';
import { useCountsStore } from '../store/countsStore';
import { getErrorMessage } from '../api/client';

export const LOGOUT_FAILED = 'Çıkış yapılamadı.';

/**
 * Çıkış düğmesi. Sunucu çıkışı onaylamazsa yerel oturum KORUNUR ve hata + "Tekrar dene"
 * gösterilir (çerez/sunucu satırı duruyor olabilir).
 */
export function LogoutButton({ label = 'Çıkış yap', variant = 'secondary' }: { label?: string; variant?: 'secondary' | 'ghost' }) {
  const logout = useSessionStore((s) => s.logout);
  const resetCounts = useCountsStore((s) => s.reset);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await logout();
      resetCounts();
      navigate('/giris', { replace: true });
    } catch (err) {
      setError(getErrorMessage(err, 'Sunucuya ulaşılamadı.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack-sm">
      {error ? (
        <Alert tone="danger" title={LOGOUT_FAILED} action={<Button size="sm" variant="primary" loading={busy} onClick={run}>Tekrar dene</Button>}>
          {error} Oturumunuz bu cihazda hâlâ açık.
        </Alert>
      ) : (
        <Button variant={variant} loading={busy} onClick={run}>{label}</Button>
      )}
    </div>
  );
}
