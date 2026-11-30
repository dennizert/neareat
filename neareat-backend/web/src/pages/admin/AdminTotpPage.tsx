import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AuthLayout } from '../../components/AuthLayout';
import { Alert } from '../../components/Feedback';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { OtpInput } from '../../components/OtpInput';
import { classifyMfaError, verifyMfa, type MfaErrorKind } from '../../api/admin';
import { logout as serverLogout } from '../../api/client';
import { useSessionStore } from '../../store/sessionStore';
import { adminPathForMfa } from '../../routes/adminGuards';
import { setRemainingRecoveryCodes } from '../../utils/adminMfa';

const CLOCK_HINT = 'Kod kabul edilmiyorsa telefonunuzun saatinin otomatik ayarlı olduğundan emin olun.';

/** `/panel/admin/2fa` — TOTP ya da kurtarma kodu (FAZ2-ANALIZ §3-B). */
export default function AdminTotpPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const clear = useSessionStore((s) => s.clear);
  const setMfa = useSessionStore((s) => s.setMfa);
  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [error, setError] = useState<{ kind: MfaErrorKind | 'field'; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const recoveryRef = useRef<HTMLInputElement>(null);
  const otpRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    (mode === 'recovery' ? recoveryRef : otpRef).current?.focus();
  }, [mode]);

  async function submit(input: { code: string } | { recoveryCode: string }) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await verifyMfa(input);
      setRemainingRecoveryCodes(result.usedRecoveryCode ? result.recoveryCodesRemaining : null);
      setMfa('none');
      navigate(adminPathForMfa('none', params.get('donus')), { replace: true });
    } catch (err) {
      const e = classifyMfaError(err);
      if (e.kind === 'sessionGone') {
        // 5 hatalı deneme → sunucu oturumu sildi; baştan şifre (§3-B.3).
        clear('mfaReset');
        return;
      }
      if (e.kind === 'enrollRequired') {
        // 409 MFA_ENROLL_REQUIRED: 2FA kaydı yok/silinmiş (ör. `admin:mfa-reset`) → kurulum.
        setMfa('enroll');
        return;
      }
      setError({ kind: e.kind, message: e.message });
      setCode('');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function onRecoverySubmit(e: FormEvent) {
    e.preventDefault();
    const v = recovery.trim();
    if (!v) {
      setError({ kind: 'field', message: 'Kurtarma kodunu girin.' });
      return;
    }
    submit({ recoveryCode: v });
  }

  async function backToLogin() {
    try { await serverLogout(); } catch {}
    clear(null);
  }

  return (
    <AuthLayout title="İki adımlı doğrulama" subtitle="Yönetici paneline girmek için kimliğinizi doğrulayın.">
      <div className="stack">
        {mode === 'totp' ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) submit({ code }); else setError({ kind: 'field', message: '6 haneli kodu girin.' }); }} noValidate>
            <Alert icon="shield" title="Doğrulama uygulamanızdaki 6 haneli kodu girin." />
            <OtpInput
              ref={otpRef}
              label="Doğrulama kodu"
              value={code}
              onChange={setCode}
              onComplete={(c) => submit({ code: c })}
              error={error?.message}
              hint={error?.kind === 'codeInvalid' && !/saat/i.test(error.message) ? CLOCK_HINT : undefined}
              disabled={busy || error?.kind === 'locked'}
            />
            <Button type="submit" variant="primary" block loading={busy} disabled={error?.kind === 'locked'}>Doğrula</Button>
            <Button variant="ghost" block onClick={() => { setMode('recovery'); setError(null); }}>Kurtarma kodu kullan</Button>
          </form>
        ) : (
          <form className="stack" onSubmit={onRecoverySubmit} noValidate>
            <Alert icon="lock" title="Kurtarma kodu">Kurulumda kaydettiğiniz kodlardan birini girin. Her kod yalnızca bir kez kullanılır.</Alert>
            <Field id="kurtarma" label="Kurtarma kodu" error={error?.message}>
              <input ref={recoveryRef} className="input log" autoComplete="off" autoCapitalize="characters" spellCheck={false} value={recovery} onChange={(e) => setRecovery(e.target.value)} disabled={busy || error?.kind === 'locked'} />
            </Field>
            <div aria-live="assertive" className="sr-only">{error?.message}</div>
            <Button type="submit" variant="primary" block loading={busy} disabled={error?.kind === 'locked'}>Kurtarma koduyla gir</Button>
            <Button variant="ghost" block onClick={() => { setMode('totp'); setError(null); }}>Doğrulama koduna dön</Button>
          </form>
        )}
        <Button variant="ghost" block onClick={backToLogin}>Farklı hesapla giriş yap</Button>
      </div>
    </AuthLayout>
  );
}
