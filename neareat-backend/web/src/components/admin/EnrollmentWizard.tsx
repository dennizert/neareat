import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert } from '../Feedback';
import { Button } from '../Button';
import { Field, PasswordInput } from '../Field';
import { OtpInput } from '../OtpInput';
import { QrCode, groupKey, manualKeyFromUri } from '../QrCode';
import { RecoveryCodesPanel } from './RecoveryCodesPanel';
import {
  activateEnrollment, classifyMfaError, confirmEnrollment, mfaErrorMessage, startEnrollment, type MfaErrorKind,
} from '../../api/admin';
import { clearCodesPending, copyText, markCodesPending } from '../../utils/adminMfa';
import { toast } from '../../store/toastStore';

type Step = 'start' | 'email' | 'qr' | 'codes';
const STEP_LABELS: Record<Exclude<Step, 'codes'>, string> = { start: 'E-posta kodu', email: 'E-posta kodu', qr: 'Doğrulama uygulaması' };

export interface EnrollmentWizardProps {
  /** `initial`: ilk giriş (şifre zaten girildi). `reenroll`: oturum içi yeniden kurulum (şifre ister). */
  mode: 'initial' | 'reenroll';
  account: string | null | undefined;
  /** Kodlar kaydedildi onayı verildi. */
  onDone: () => void;
  /** Oturum silindi / süresi doldu (401). */
  onSessionGone: () => void;
  onCancel?: () => void;
}

/**
 * 2FA kaydı (FAZ2-ANALIZ §3-A, §3-C): e-posta kodu → QR (yerel çizim) + elle anahtar →
 * ilk TOTP → kurtarma kodları. otpauth URI'si ve kodlar yalnızca bu bileşenin belleğinde.
 */
export function EnrollmentWizard({ mode, account, onDone, onSessionGone, onCancel }: EnrollmentWizardProps) {
  const [step, setStep] = useState<Step>('start');
  const [password, setPassword] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [totp, setTotp] = useState('');
  const [uri, setUri] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState<{ kind: MfaErrorKind | 'field'; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  // Bileşen kapanınca sır bellekte kalmasın.
  useEffect(() => () => { setUri(null); setCodes([]); }, []);

  async function run(fn: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      const kind = classifyMfaError(err);
      if (kind === 'sessionGone') { onSessionGone(); return; }
      setError({ kind, message: kind === 'invalid' && step === 'start' && mode === 'reenroll' ? 'Şifre hatalı.' : mfaErrorMessage(kind, err) });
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
      await startEnrollment(mode === 'reenroll' ? password : undefined);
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
        setUri(await confirmEnrollment(c));
        setStep('qr');
      } catch (err) {
        if (classifyMfaError(err) === 'expired') setEmailCode('');
        throw err;
      }
    });
  }

  function activate(c = totp) {
    if (c.length !== 6) { setError({ kind: 'field', message: '6 haneli kodu girin.' }); return; }
    run(async () => {
      try {
        markCodesPending(); // yanıt gelir gelmez sayfa yenilenirse "kodlar bir daha gösterilmez" ekranı
        const r = await activateEnrollment(c);
        setUri(null); // sır artık gerekmiyor
        setCodes(r.recoveryCodes);
        setStep('codes');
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
    onDone();
  }

  const key = uri ? manualKeyFromUri(uri) : null;

  if (step === 'codes') {
    return (
      <div className="stack">
        <Alert tone="success" title="İki adımlı doğrulama etkin." />
        {codes.length ? (
          <RecoveryCodesPanel codes={codes} account={account} onContinue={finish} continueLabel={mode === 'initial' ? 'Panele geç' : 'Tamam'} />
        ) : (
          <>
            <Alert tone="warning" title="Kurtarma kodları alınamadı.">Hesap güvenliği sayfasından yeni kurtarma kodu üretin.</Alert>
            <Button variant="primary" block onClick={finish}>Devam et</Button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="stack">
      <ol className="stepper" aria-label="Kurulum adımları">
        {(['email', 'qr'] as const).map((s, i) => {
          const order = { start: 0, email: 0, qr: 1 }[step];
          return (
            <li key={s} data-done={i < order ? 'true' : undefined} aria-current={i === order ? 'step' : undefined}>
              <span className="stepper-label">{STEP_LABELS[s]}</span>
            </li>
          );
        })}
      </ol>

      {step === 'start' && (
        <form className="stack" onSubmit={sendCode} noValidate>
          {mode === 'initial' ? (
            <p className="muted">Yönetici paneli iki adımlı doğrulama ister. Önce <strong>{account ?? 'hesap e-postanıza'}</strong> 6 haneli bir doğrulama kodu göndereceğiz (10 dakika geçerli).</p>
          ) : (
            <>
              <p className="muted">Yeni telefonunuzu bağlamak için şifrenizi girin; ardından e-postanıza bir kod göndereceğiz. Yeni kurulum etkinleşince eski doğrulama uygulaması ve diğer bütün web oturumlarınız geçersiz olur.</p>
              <Field id="reenroll-pw" label="Şifre" error={error?.kind === 'field' || error?.kind === 'invalid' ? error.message : undefined}>
                <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
            </>
          )}
          {error && error.kind !== 'field' && !(mode === 'reenroll' && error.kind === 'invalid') && <Alert tone="danger">{error.message}</Alert>}
          <Button type="submit" variant="primary" block loading={busy}>Kodu gönder</Button>
          {onCancel && <Button variant="ghost" block onClick={onCancel}>Vazgeç</Button>}
        </form>
      )}

      {step === 'email' && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); confirm(); }} noValidate>
          <p className="muted">E-postanıza gelen 6 haneli kodu girin.</p>
          <OtpInput label="E-posta kodu" value={emailCode} onChange={setEmailCode} onComplete={confirm} error={error?.message} disabled={busy} autoFocus />
          <Button type="submit" variant="primary" block loading={busy}>Doğrula</Button>
          <Button variant="ghost" block disabled={busy} onClick={() => { setStep('start'); setError(null); }}>Yeni kod iste</Button>
        </form>
      )}

      {step === 'qr' && uri && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); activate(); }} noValidate>
          <p className="muted">Doğrulama uygulamanızla (Google Authenticator, Microsoft Authenticator, 1Password vb.) QR kodu tarayın.</p>
          <div className="qr-box"><QrCode value={uri} label="İki adımlı doğrulama QR kodu" /></div>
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
      {step === 'qr' && !uri && (
        <Alert tone="danger" title="Kurulum bilgisi kayboldu." action={<Button size="sm" onClick={() => setStep('start')}>Baştan başla</Button>}>
          Güvenlik gereği doğrulama anahtarı yalnızca bir kez verilir.
        </Alert>
      )}
    </div>
  );
}
