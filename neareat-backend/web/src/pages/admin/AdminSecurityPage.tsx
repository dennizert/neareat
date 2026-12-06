import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../../components/AuthLayout';
import { Alert } from '../../components/Feedback';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/Dialog';
import { OtpInput } from '../../components/OtpInput';
import { EnrollmentWizard } from '../../components/admin/EnrollmentWizard';
import { RecoveryCodesPanel } from '../../components/admin/RecoveryCodesPanel';
import { classifyMfaError, regenerateRecoveryCodes } from '../../api/admin';
import { getErrorMessage } from '../../api/client';
import { useSessionStore } from '../../store/sessionStore';
import { useAdminCountsStore } from '../../store/adminCountsStore';
import { isLowRecovery } from '../../utils/adminMfa';
import { toast } from '../../store/toastStore';

/** `/panel/admin/hesap-guvenligi` (FAZ2-ANALIZ §3-C). */
export default function AdminSecurityPage() {
  const user = useSessionStore((s) => s.user);
  const clear = useSessionStore((s) => s.clear);
  const logoutAll = useSessionStore((s) => s.logoutAll);
  const resetCounts = useAdminCountsStore((s) => s.reset);
  const remaining = useAdminCountsStore((s) => s.recoveryCodesRemaining);
  const setRemaining = useAdminCountsStore((s) => s.setRecoveryCodesRemaining);
  const loadMfaSummary = useAdminCountsStore((s) => s.loadMfaSummary);
  useEffect(() => { loadMfaSummary(); }, [loadMfaSummary]);
  const navigate = useNavigate();

  // Kurtarma kodu yenileme
  const [regenCode, setRegenCode] = useState('');
  const [regenError, setRegenError] = useState<string | null>(null);
  const [regenBusy, setRegenBusy] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const regenBusyRef = useRef(false);

  // Yeniden kurulum
  const [reenrolling, setReenrolling] = useState(false);

  // Tüm oturumlar
  const [confirmAll, setConfirmAll] = useState(false);
  const [allBusy, setAllBusy] = useState(false);
  const [allError, setAllError] = useState<string | null>(null);

  async function regenerate(code = regenCode) {
    if (regenBusyRef.current) return;
    if (code.length !== 6) { setRegenError('6 haneli kodu girin.'); return; }
    regenBusyRef.current = true;
    setRegenBusy(true);
    setRegenError(null);
    try {
      const r = await regenerateRecoveryCodes(code);
      setRemaining(r.recoveryCodes.length);
      setNewCodes(r.recoveryCodes);
      setRegenCode('');
    } catch (err) {
      const e = classifyMfaError(err);
      if (e.kind === 'sessionGone') { clear('expired'); return; }
      setRegenError(e.message);
      setRegenCode('');
    } finally {
      regenBusyRef.current = false;
      setRegenBusy(false);
    }
  }

  async function doLogoutAll() {
    if (allBusy) return;
    setAllBusy(true);
    try {
      await logoutAll();
    } catch (err) {
      setAllError(getErrorMessage(err, 'Sunucuya ulaşılamadı.'));
      setAllBusy(false);
      setConfirmAll(false);
      return;
    }
    resetCounts();
    toast('Tüm web oturumlarınız kapatıldı.', 'success');
    navigate('/admin/giris', { replace: true });
  }

  return (
    <>
      <PageHeader title="Hesap güvenliği" description={user?.email ?? undefined} />

      <section className="card section" aria-labelledby="sec-codes">
        <h2 id="sec-codes" className="card-title">Kurtarma kodları</h2>
        <p className="row" style={{ marginTop: 'var(--space-2)' }} aria-live="polite">
          {remaining == null ? <span className="subtle">Kalan kod sayısı yükleniyor…</span> : (
            <span className={`badge ${isLowRecovery(remaining) ? 'badge-danger' : 'badge-success'} no-dot`}>{remaining} kurtarma kodu kaldı</span>
          )}
          {isLowRecovery(remaining) && <span className="subtle">Kodlarınız azaldı; yenilerini üretin.</span>}
        </p>
        {newCodes ? (
          <div style={{ marginTop: 'var(--space-3)' }}>
            <RecoveryCodesPanel codes={newCodes} account={user?.email} continueLabel="Tamam" onContinue={() => { setNewCodes(null); toast('Yeni kurtarma kodları etkin.', 'success'); }} />
          </div>
        ) : (
          <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); regenerate(); }} noValidate>
            <p className="muted">Yeni 10 kod üretilir; eski kodların hepsi geçersiz olur. Onaylamak için doğrulama uygulamanızdaki kodu girin.</p>
            <OtpInput label="Doğrulama kodu" value={regenCode} onChange={setRegenCode} onComplete={regenerate} error={regenError} disabled={regenBusy} />
            <div><Button type="submit" variant="primary" loading={regenBusy}>Kodları yenile</Button></div>
          </form>
        )}
      </section>

      <section className="card section" aria-labelledby="sec-reenroll">
        <h2 id="sec-reenroll" className="card-title">İki adımlı doğrulamayı yeniden kur</h2>
        {reenrolling ? (
          <div style={{ marginTop: 'var(--space-3)' }}>
            <EnrollmentWizard
              mode="reenroll"
              account={user?.email}
              onDone={({ otherSessionsRevoked }) => { setReenrolling(false); toast(`Yeni doğrulama uygulaması etkin.${otherSessionsRevoked ? ' Diğer web oturumlarınız kapatıldı.' : ''}`, 'success'); }}
              onSessionGone={() => clear('mfaReset')}
              onCancel={() => setReenrolling(false)}
            />
          </div>
        ) : (
          <div className="stack">
            <p className="muted">Telefonunuzu değiştirdiyseniz kullanın. Şifreniz ve e-postanıza gelen kodla doğrulanır.</p>
            <div><Button variant="secondary" icon="shield" onClick={() => setReenrolling(true)}>Yeniden kur</Button></div>
          </div>
        )}
      </section>

      <section className="card section" aria-labelledby="sec-sessions">
        <h2 id="sec-sessions" className="card-title">Oturumlar</h2>
        <div className="stack">
          {allError && <Alert tone="danger" title="Oturumlar kapatılamadı.">{allError} Oturumunuz hâlâ açık.</Alert>}
          <p className="muted">Bu hesapla açık olan bütün web oturumlarını (bu cihaz dahil) kapatır.</p>
          <div><Button variant="danger" icon="logout" onClick={() => { setAllError(null); setConfirmAll(true); }}>Tüm oturumlardan çık</Button></div>
        </div>
      </section>

      <ConfirmDialog
        open={confirmAll}
        title="Tüm oturumlardan çıkılsın mı?"
        message="Bu hesapla açık olan bütün web oturumları kapatılacak; tekrar şifre ve doğrulama koduyla giriş yapmanız gerekecek."
        confirmLabel="Hepsinden çıkış yap"
        tone="danger"
        busy={allBusy}
        onConfirm={doLogoutAll}
        onClose={() => setConfirmAll(false)}
      />
    </>
  );
}
