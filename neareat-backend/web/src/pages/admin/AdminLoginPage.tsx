import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AuthLayout } from '../../components/AuthLayout';
import { Alert } from '../../components/Feedback';
import { Button } from '../../components/Button';
import { Field, PasswordInput } from '../../components/Field';
import { classifyAuthError, type AuthErrorKind } from '../../api/client';
import { useSessionStore, WrongRoleError } from '../../store/sessionStore';
import { adminPathForMfa } from '../../routes/adminGuards';
import { validateEmail } from '../../utils/validation';
import { LOCK_MS } from '../LoginPage';

function ErrorBanner({ kind }: { kind: AuthErrorKind }) {
  switch (kind) {
    case 'invalid':
    case 'role':
      // Hesap rolü sızdırılmaz: restoran/kullanıcı hesabı da yanlış şifreyle aynı mesajı alır.
      return <Alert tone="danger" title="E-posta veya şifre hatalı.">Lütfen bilgilerinizi kontrol edip tekrar deneyin.</Alert>;
    case 'security':
      return <Alert tone="danger" title="Güvenlik doğrulaması başarısız.">Sayfayı yenileyip tekrar deneyin.</Alert>;
    case 'suspended':
      return <Alert tone="danger" icon="lock" title="Hesabınız askıya alınmıştır." />;
    case 'locked':
      return <Alert tone="danger" icon="lock" title="Çok fazla deneme yapıldı.">Güvenliğiniz için 15 dakika sonra tekrar deneyin.</Alert>;
    case 'network':
      return <Alert tone="danger" title="Sunucuya ulaşılamadı.">Bağlantınızı kontrol edip tekrar deneyin.</Alert>;
    default:
      return <Alert tone="danger" title="Giriş yapılamadı.">Lütfen biraz sonra tekrar deneyin.</Alert>;
  }
}

/** `/panel/admin/giris` — restoran girişinden ayrı uç ve sayfa (ADR §3, V1). Google girişi yok. */
export default function AdminLoginPage() {
  const loginAdmin = useSessionStore((s) => s.loginAdmin);
  const notice = useSessionStore((s) => s.notice);
  const setNotice = useSessionStore((s) => s.setNotice);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [error, setError] = useState<AuthErrorKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [lockedUntil, setLockedUntil] = useState(0);
  const lockTimer = useRef<number | undefined>(undefined);
  const [shownNotice] = useState(notice);

  useEffect(() => { if (notice) setNotice(null); }, [notice, setNotice]);
  useEffect(() => () => window.clearTimeout(lockTimer.current), []);
  const locked = lockedUntil > Date.now();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy || locked) return;
    const eErr = validateEmail(email);
    const pErr = password ? null : 'Bu alan zorunludur.';
    setEmailError(eErr);
    setPasswordError(pErr);
    if (eErr || pErr) return;
    setBusy(true);
    setError(null);
    try {
      await loginAdmin(email.trim().toLowerCase(), password);
      setPassword('');
      navigate(adminPathForMfa(useSessionStore.getState().mfa, params.get('donus')), { replace: true });
    } catch (err) {
      const kind = err instanceof WrongRoleError ? 'invalid' : classifyAuthError(err);
      setError(kind);
      if (kind === 'locked') {
        setLockedUntil(Date.now() + LOCK_MS);
        window.clearTimeout(lockTimer.current);
        lockTimer.current = window.setTimeout(() => setLockedUntil(0), LOCK_MS);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Yönetici girişi" subtitle="Eatlas sistem yönetimi. İki adımlı doğrulama zorunludur.">
      <form className="stack" onSubmit={onSubmit} noValidate>
        {shownNotice === 'expired' && <Alert tone="warning" title="Oturumunuz sona erdi.">Güvenliğiniz için yönetici oturumu 30 dakika işlem yapılmayınca kapanır. Tekrar giriş yapın.</Alert>}
        {shownNotice === 'loggedOut' && <Alert tone="success" title="Çıkış yaptınız." />}
        {shownNotice === 'accountLocked' && <Alert tone="danger" icon="lock" title="Hesabınız geçici olarak kilitlendi.">Çok fazla hatalı doğrulama denemesi yapıldı. 15 dakika sonra tekrar giriş yapın.</Alert>}
        {shownNotice === 'mfaReset' && <Alert tone="danger" title="Çok fazla hatalı doğrulama denemesi.">Güvenliğiniz için oturum kapatıldı. Şifrenizle baştan giriş yapın.</Alert>}
        {error && <ErrorBanner kind={error} />}
        <Field id="admin-email" label="E-posta" error={emailError ?? undefined}>
          <input className="input" type="email" autoComplete="username" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field id="admin-sifre" label="Şifre" error={passwordError ?? undefined}>
          <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <div className="row-between">
          <span />
          <Link to="/sifre-sifirla" className="subtle" style={{ color: 'var(--text-link)' }}>Şifremi unuttum</Link>
        </div>
        <Button type="submit" variant="primary" block loading={busy} disabled={locked}>Devam et</Button>
      </form>
    </AuthLayout>
  );
}
