import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert } from '../Feedback';
import { Button } from '../Button';
import { Field, PasswordInput } from '../Field';
import { OtpInput } from '../OtpInput';
import { QrCode, groupKey } from '../QrCode';
import { RecoveryCodesPanel } from './RecoveryCodesPanel';
import { activateEnrollment, classifyMfaError, confirmEnrollment, startEnrollment, type MfaErrorKind } from '../../api/admin';
import { clearCodesPending, copyText, markCodesPending } from '../../utils/adminMfa';
import { toast } from '../../store/toastStore';
import type { MfaEnrollment } from '../../types/admin';

type Step = 'start' | 'email' | 'qr' | 'done';
const STEPS: { key: 'email' | 'qr'; label: string }[] = [
  { key: 'email', label: 'E-posta kodu' },
  { key: 'qr', label: 'Doğrulama uygulaması' },
];

export interface EnrollmentWizardProps {
  /** `initial`: ilk giriş (şifre zaten girildi). `reenroll`: oturum içi yeniden kurulum (şifre ister). */
  mode: 'initial' | 'reenroll';
  account: string | null | undefined;
  /** İlk kayıtta kodlar kaydedildi onayı; yeniden kurulumda "Tamam". */
  onDone: (result: { otherSessionsRevoked: boolean }) => void;
  /** Oturum silindi / süresi doldu (401). */
  onSessionGone: () => void;
  /** 409 MFA_ALREADY_ENABLED: başka sekmede kurulum tamamlanmış. */
  onAlreadyEnabled?: () => void;
  onCancel?: () => void;
}

/**
 * 2FA kaydı (FAZ2-ANALIZ §3-A, §3-C; sözleşme PR #558): e-posta kodu (10 dk) → QR (yerel çizim)
 * + `manualEntryKey` → ilk TOTP → ilk kayıtta 10 kurtarma kodu. Yeniden kurulumda kod dönmez
 * (mevcut kodlar geçerli kalır) ve diğer web oturumları kapanır. Sır yalnızca bellekte.
 */
export function EnrollmentWizard({ mode, account, onDone, onSessionGone, onAlreadyEnabled, onCancel }: EnrollmentWizardProps) {
  const [step, setStep] = useState<Step>('start');
  const [password, setPassword] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [totp, setTotp] = useState('');
  const [enrollment, setEnrollment] = useState<MfaEnrollment | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [revoked, setRevoked] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [expiresMin, setExpiresMin] = useState(10);
  const [error, setError] = useState<{ kind: MfaErrorKind | 'field'; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  // Bileşen kapanınca sır bellekte kalmasın.
  useEffect(() => () => { setEnrollment(null); setCodes([]); }, []);

  async function run(fn: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      const e = classifyMfaError(err);
      if (e.kind === 'sessionGone') { onSessionGone(); return; }
      // İlk kurulumda şifre alanı yok: şifre hataları/409 "kurulum zaten bitmiş" demektir (başka
      // sekme ya da yarım kalan etkinleştirme). Görünür hata + oturumu yeniden çekip doğru ekrana.
      if (mode === 'initial' && (e.kind === 'alreadyEnabled' || e.kind === 'passwordInvalid' || e.kind === 'passwordRequired')) {
        const msg = 'İki adımlı doğrulama bu hesapta zaten etkin. Doğrulama ekranına yönlendiriliyorsunuz.';
        setError({ kind: e.kind, message: msg });
        toast(msg, 'info'); // yönlendirmeden sonra da görünür kalsın
        onAlreadyEnabled?.();
        return;
      }
      if (e.kind === 'enrollNotStarted') { setStep('start'); setEnrollment(null); }
      setError({ kind: e.kind, message: e.message });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function sendCode(e?: FormEvent) {
    e?.preventDefault();
    if (mode === 'reenroll' && !password) {
      setError({ kind: 'field', message: 'Şifrenizi girin.' });
      return;
    }
    run(async () => {
      const r = await startEnrollment(mode === 'reenroll' ? password : undefined);
      setExpiresMin(Math.max(1, Math.round(r.expiresInSeconds / 60)));
      setPassword('');
      setEmailCode('');
      setStep('email');
      toast('Doğrulama kodu e-posta adresinize gönderildi.', 'success');
    });
  }

  function confirm(c = emailCode) {
    if (c.length !== 6) { setError({ kind: 'field', message: '6 haneli kodu girin.' }); return; }
    run(async () => {
      try {
        setEnrollment(await confirmEnrollment(c));
        setStep('qr');
      } catch (err) {
        setEmailCode('');
        throw err;
      }
    });
  }

  function activate(c = totp) {
    if (c.length !== 6) { setError({ kind: 'field', message: '6 haneli kodu girin.' }); return; }
    run(async () => {
      try {
        // Yanıt gelir gelmez sayfa yenilenirse "kodlar bir daha gösterilmez" ekranı çıksın.
        if (mode === 'initial') markCodesPending();
        const r = await activateEnrollment(c);
        setEnrollment(null); // sır artık gerekmiyor
        setCodes(r.recoveryCodes);
        setRevoked(r.otherSessionsRevoked);
        setRefreshFailed(!r.sessionRefreshed);
        setStep('done');
      } catch (err) {
        clearCodesPending();
        setTotp('');
        throw err;
      }
    });
  }

  function finish() {
    clearCodesPending();
    setCodes([]);
    onDone({ otherSessionsRevoked: revoked });
  }

  if (step === 'done') {
    return (
      <div className="stack">
        {refreshFailed && (
          <Alert tone="warning" title="Oturum bilgisi yenilenemedi.">
            İşleminiz tamamlandı. {mode === 'initial' ? 'Kodları kaydettikten sonra panele geçerken sorun yaşarsanız sayfayı yenileyin.' : 'Sorun yaşarsanız sayfayı yenileyin.'}
          </Alert>
        )}
        <Alert tone="success" title={mode === 'initial' ? 'İki adımlı doğrulama etkin.' : 'Yeni doğrulama uygulaması etkin.'}>
          {mode === 'reenroll' && (
            <>Eski uygulamadaki kodlar artık geçersiz. Kurtarma kodlarınız değişmedi.{revoked ? ' Diğer bütün web oturumlarınız kapatıldı.' : ''}</>
          )}
        </Alert>
        {mode === 'initial' && codes.length > 0 ? (
          <RecoveryCodesPanel codes={codes} account={account} onContinue={finish} continueLabel="Panele geç" />
        ) : (
          <>
            {mode === 'initial' && <Alert tone="warning" title="Kurtarma kodları alınamadı.">Hesap güvenliği sayfasından yeni kurtarma kodu üretin.</Alert>}
            <Button variant="primary" block onClick={finish}>{mode === 'initial' ? 'Devam et' : 'Tamam'}</Button>
          </>
        )}
      </div>
    );
  }

  const order = step === 'qr' ? 1 : 0;
  const key = enrollment?.manualEntryKey ?? null;
  // Şifre hatası yalnızca şifre alanı olan modda alana bağlanır; aksi halde genel uyarıda görünür.
  const passwordError = mode === 'reenroll' && error && (error.kind === 'passwordInvalid' || (error.kind === 'field' && step === 'start')) ? error.message : undefined;

  return (
    <div className="stack">
      <ol className="stepper" aria-label="Kurulum adımları">
        {STEPS.map((s, i) => (
          <li key={s.key} data-done={i < order ? 'true' : undefined} aria-current={i === order ? 'step' : undefined}>
            <span className="stepper-label">{s.label}</span>
          </li>
        ))}
      </ol>

      {step === 'start' && (
        <form className="stack" onSubmit={sendCode} noValidate>
          {mode === 'initial' ? (
            <p className="muted">Yönetici paneli iki adımlı doğrulama ister. Önce <strong>{account ?? 'hesap e-postanıza'}</strong> 6 haneli bir doğrulama kodu göndereceğiz (10 dakika geçerli).</p>
          ) : (
            <>
              <p className="muted">Yeni telefonunuzu bağlamak için şifrenizi girin; ardından e-postanıza bir kod göndereceğiz. Yeni kurulum etkinleşince eski doğrulama uygulaması ve diğer bütün web oturumlarınız geçersiz olur.</p>
              <Field id="reenroll-pw" label="Şifre" error={passwordError}>
                <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
            </>
          )}
          {error && !passwordError && <Alert tone="danger">{error.message}</Alert>}
          <Button type="submit" variant="primary" block loading={busy} disabled={error?.kind === 'throttled' || error?.kind === 'locked'}>Kodu gönder</Button>
          {onCancel && <Button variant="ghost" block onClick={onCancel}>Vazgeç</Button>}
        </form>
      )}

      {step === 'email' && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); confirm(); }} noValidate>
          <p className="muted">E-postanıza gelen 6 haneli kodu girin ({expiresMin} dakika geçerli).</p>
          <OtpInput label="E-posta kodu" value={emailCode} onChange={setEmailCode} onComplete={confirm} error={error?.message} disabled={busy} autoFocus />
          <Button type="submit" variant="primary" block loading={busy}>Doğrula</Button>
          <Button variant="ghost" block disabled={busy} onClick={() => { setStep('start'); setError(null); }}>Yeni kod iste</Button>
        </form>
      )}

      {step === 'qr' && enrollment && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); activate(); }} noValidate>
          <p className="muted">Doğrulama uygulamanızla (Google Authenticator, Microsoft Authenticator, 1Password vb.) QR kodu tarayın.</p>
          <div className="qr-box"><QrCode value={enrollment.otpauthUri} label="İki adımlı doğrulama QR kodu" /></div>
          {key && (
            <div className="stack-sm">
              <div className="label">QR okutamıyorsanız bu anahtarı elle girin</div>
              <div className="row-between">
                <code className="manual-key" aria-label={`Anahtar: ${key.split('').join(' ')}`}>{groupKey(key)}</code>
                <Button size="sm" variant="secondary" onClick={async () => { const ok = await copyText(key); toast(ok ? 'Anahtar kopyalandı.' : 'Kopyalanamadı.', ok ? 'success' : 'error'); }}>Kopyala</Button>
              </div>
            </div>
          )}
          <OtpInput label="Uygulamadaki 6 haneli kod" value={totp} onChange={setTotp} onComplete={activate} error={error?.message} hint="Kod kabul edilmiyorsa telefonunuzun saatinin otomatik ayarlı olduğundan emin olun." disabled={busy} />
          <Button type="submit" variant="primary" block loading={busy}>Etkinleştir</Button>
        </form>
      )}
    </div>
  );
}
