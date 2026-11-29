import { useState } from 'react';
import { AuthLayout } from '../components/AuthLayout';
import { Alert, EmptyState } from '../components/Feedback';
import { Button } from '../components/Button';
import { LogoutButton } from '../components/LogoutButton';
import { getErrorMessage, getStatus, resendVerification } from '../api/client';
import { useSessionStore } from '../store/sessionStore';

/**
 * Engelleyici "E-posta adresini doğrula" ekranı (kullanıcı kararı): oturum `emailVerified:false`
 * ise ya da bir istek `403 EMAIL_NOT_VERIFIED` döndüyse panel yerine bu ekran gösterilir.
 */
export default function VerifyEmailPrompt() {
  const user = useSessionStore((s) => s.user);
  const justSent = useSessionStore((s) => s.verificationJustSent);
  const refresh = useSessionStore((s) => s.refresh);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);

  async function resend() {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await resendVerification();
      setResult({ tone: 'success', text: r?.message || 'Doğrulama e-postası tekrar gönderildi.' });
    } catch (err) {
      const s = getStatus(err);
      if (s === 429) setResult({ tone: 'warning', text: getErrorMessage(err, 'Çok fazla doğrulama e-postası talebi. Lütfen biraz sonra tekrar deneyin.') });
      else if (s === 400 && /zaten doğrulanmış/i.test(getErrorMessage(err, ''))) { await refresh().catch(() => false); }
      else setResult({ tone: 'danger', text: getErrorMessage(err, 'E-posta gönderilemedi. Lütfen tekrar deneyin.') });
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    setChecking(true);
    setResult(null);
    try {
      await refresh();
      if (useSessionStore.getState().user?.emailVerified === false) {
        setResult({ tone: 'warning', text: 'E-posta adresiniz henüz doğrulanmamış görünüyor.' });
      }
    } catch (err) {
      setResult({ tone: 'danger', text: getErrorMessage(err) });
    } finally {
      setChecking(false);
    }
  }

  return (
    <AuthLayout title="E-posta adresini doğrula">
      <div style={{ padding: 'var(--space-4) 0' }} className="stack">
        {justSent && <Alert tone="success" title="Doğrulama e-postası gönderdik.">Gelen kutunuzu (ve istenmeyen klasörünü) kontrol edin.</Alert>}
        <EmptyState icon="mail" title="Panele devam etmek için e-postanızı doğrulayın">
          Doğrulama bağlantısını {user?.email ? <strong>{user.email}</strong> : 'e-posta adresinize'} gönderdik. Bağlantıya tıkladıktan sonra bu sayfaya dönün.
        </EmptyState>
        {result && <Alert tone={result.tone}>{result.text}</Alert>}
        <Button variant="primary" block loading={busy} onClick={resend}>Doğrulama e-postasını tekrar gönder</Button>
        <Button variant="secondary" block loading={checking} onClick={check}>Doğruladım, devam et</Button>
        <div style={{ textAlign: 'center' }}><LogoutButton variant="ghost" /></div>
      </div>
    </AuthLayout>
  );
}
