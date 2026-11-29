import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AuthLayout } from '../components/AuthLayout';
import { EmptyState } from '../components/Feedback';
import { Button } from '../components/Button';
import { getErrorMessage, getStatus, resendVerification, verifyEmail } from '../api/client';
import { useSessionStore } from '../store/sessionStore';

type View = 'verifying' | 'invalid' | 'error' | 'resent' | 'resendFailed';

/**
 * `/panel/eposta-dogrula?token=` — e-postadaki bağlantı. Oturumdan bağımsız çalışır:
 * başarıda oturum varsa yeniden çekilip panele, yoksa "doğrulandı" bilgisiyle girişe gidilir.
 */
export default function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const navigate = useNavigate();
  const status = useSessionStore((s) => s.status);
  const refresh = useSessionStore((s) => s.refresh);
  const setNotice = useSessionStore((s) => s.setNotice);
  const [view, setView] = useState<View>(token ? 'verifying' : 'invalid');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    (async () => {
      try {
        await verifyEmail(token);
      } catch (err) {
        if (getStatus(err) === 400) setView('invalid');
        else { setMessage(getErrorMessage(err)); setView('error'); }
        return;
      }
      let hasSession = false;
      try { hasSession = await refresh(); } catch { hasSession = false; }
      if (hasSession) {
        navigate('/', { replace: true });
      } else {
        setNotice('emailVerified');
        navigate('/giris', { replace: true });
      }
    })();
  }, [token, refresh, navigate, setNotice]);

  async function resend() {
    setBusy(true);
    try {
      await resendVerification();
      setView('resent');
    } catch (err) {
      setMessage(getStatus(err) === 401
        ? 'Yeni bağlantı istemek için önce giriş yapın.'
        : getErrorMessage(err, 'E-posta gönderilemedi.'));
      setView('resendFailed');
    } finally {
      setBusy(false);
    }
  }

  const loggedIn = status === 'authenticated';
  const resendAction = loggedIn
    ? <Button variant="primary" loading={busy} onClick={resend}>Doğrulama e-postasını tekrar gönder</Button>
    : <Link className="btn btn-primary" to="/giris?donus=%2F">Giriş yapıp yeni bağlantı iste</Link>;

  return (
    <AuthLayout title="E-posta doğrulama">
      <div style={{ padding: 'var(--space-4) 0' }}>
        {view === 'verifying' && <div role="status" className="subtle" style={{ textAlign: 'center' }}>Doğrulanıyor…</div>}
        {view === 'invalid' && (
          <EmptyState icon="x-circle" tone="danger" title="Bağlantı geçersiz" action={resendAction}>
            Bu doğrulama bağlantısının süresi dolmuş ya da daha önce kullanılmış.
          </EmptyState>
        )}
        {view === 'error' && (
          <EmptyState icon="x-circle" tone="danger" title="Doğrulanamadı" action={<Button variant="primary" onClick={() => window.location.reload()}>Tekrar dene</Button>}>
            {message}
          </EmptyState>
        )}
        {view === 'resent' && <EmptyState icon="mail" title="E-postanızı kontrol edin">Yeni doğrulama bağlantısı gönderildi.</EmptyState>}
        {view === 'resendFailed' && <EmptyState icon="alert" tone="warning" title="Gönderilemedi" action={resendAction}>{message}</EmptyState>}
      </div>
    </AuthLayout>
  );
}
