import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AuthLayout } from '../../components/AuthLayout';
import { Alert } from '../../components/Feedback';
import { Button } from '../../components/Button';
import { EnrollmentWizard } from '../../components/admin/EnrollmentWizard';
import { logout as serverLogout } from '../../api/client';
import { useSessionStore } from '../../store/sessionStore';
import { adminPathForMfa } from '../../routes/adminGuards';
import { clearCodesPending, hasCodesPending } from '../../utils/adminMfa';

/** `/panel/admin/2fa-kurulum` — ilk girişte zorunlu 2FA kaydı (FAZ2-ANALIZ §3-A). */
export default function AdminEnrollPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const user = useSessionStore((s) => s.user);
  const setMfa = useSessionStore((s) => s.setMfa);
  const clear = useSessionStore((s) => s.clear);
  const refresh = useSessionStore((s) => s.refresh);

  async function cancel() {
    try { await serverLogout(); } catch {}
    clear(null);
  }

  return (
    <AuthLayout title="İki adımlı doğrulamayı kurun" subtitle="Yönetici hesabınız için bir kez yapılır." wide>
      <EnrollmentWizard
        mode="initial"
        account={user?.email}
        onDone={() => {
          setMfa('none');
          navigate(adminPathForMfa('none', params.get('donus')), { replace: true });
        }}
        onSessionGone={() => clear('mfaReset')}
        onAlreadyEnabled={() => { refresh().catch(() => setMfa('required')); }}
        onCancel={cancel}
      />
    </AuthLayout>
  );
}

/**
 * Kurulum tamamlandı ama kodlar ekranı onaylanmadan sayfa yenilendi: kodlar BİR DAHA
 * gösterilmez (sunucu da vermez). Kullanıcı Hesap güvenliği'nden yeni kod üretir.
 */
export function RecoveryCodesLostScreen() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  if (!hasCodesPending()) return <Navigate to={adminPathForMfa('none', params.get('donus'))} replace />;
  function go(to: string) {
    clearCodesPending();
    navigate(to, { replace: true });
  }
  return (
    <AuthLayout title="Kurtarma kodları gösterilemiyor">
      <div className="stack">
        <Alert tone="warning" title="İki adımlı doğrulama etkin, ancak kurtarma kodları güvenlik gereği yalnızca bir kez gösterilir.">
          Kodları kaydetmediyseniz <strong>Hesap güvenliği</strong> sayfasından yenilerini üretin; eski kodlar geçersiz olur.
        </Alert>
        <Button variant="primary" block onClick={() => go('/admin/hesap-guvenligi')}>Kodları yenilemek için Hesap güvenliği</Button>
        <Button variant="ghost" block onClick={() => go('/admin')}>Kodlarımı kaydettim, panele geç</Button>
      </div>
    </AuthLayout>
  );
}
