import { useEffect } from 'react';
import { Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ToastRegion } from './components/Feedback';
import { PublicOnly, RequireApproved, RequireSession, RequireVerifiedEmail } from './routes/guards';
import { useSessionStore } from './store/sessionStore';
import LoginPage from './pages/LoginPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import RegisterPage from './pages/RegisterPage';
import ApplicationStatusPage from './pages/ApplicationStatusPage';
import OverviewPage from './pages/OverviewPage';
import ReservationsPage from './pages/ReservationsPage';
import ReservationDetailPage from './pages/ReservationDetailPage';
import OccupancyPage from './pages/OccupancyPage';
import NotificationsPage from './pages/NotificationsPage';
import InfoPage from './pages/InfoPage';
import HoursPage from './pages/HoursPage';
import MenuPage from './pages/MenuPage';
import PhotosPage from './pages/PhotosPage';
import ReviewsPage from './pages/ReviewsPage';
import DiscountPage from './pages/DiscountPage';
import CampaignPage from './pages/CampaignPage';
import AnalyticsPage from './pages/AnalyticsPage';
import NotFoundPage from './pages/NotFoundPage';
import VerifyEmailPage from './pages/VerifyEmailPage';
import { AdminPublicOnly, RequireAdmin, RequireAdminMfaStep } from './routes/adminGuards';
import { AdminShell } from './components/admin/AdminShell';
import AdminLoginPage from './pages/admin/AdminLoginPage';
import AdminTotpPage from './pages/admin/AdminTotpPage';
import AdminEnrollPage, { RecoveryCodesLostScreen } from './pages/admin/AdminEnrollPage';
import AdminSecurityPage from './pages/admin/AdminSecurityPage';
import MetricsPage from './pages/admin/MetricsPage';
import LogsPage from './pages/admin/LogsPage';
import ApprovalsPage from './pages/admin/ApprovalsPage';
import UsersPage from './pages/admin/UsersPage';
import ReportsPage from './pages/admin/ReportsPage';
import { AdminNotFoundPage } from './pages/admin/AdminNotFoundPage';
import ReviewsModerationPage from './pages/admin/ReviewsModerationPage';
import PlaceRequestsPage from './pages/admin/PlaceRequestsPage';
import SubscriptionsPage from './pages/admin/SubscriptionsPage';

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/giris" element={<PublicOnly><LoginPage /></PublicOnly>} />
      <Route path="/kayit" element={<PublicOnly><RegisterPage /></PublicOnly>} />
      {/* Şifre sıfırlama oturumdan bağımsızdır (e-postadaki bağlantı oturum açıkken de açılabilir). */}
      <Route path="/sifre-sifirla" element={<ResetPasswordPage />} />
      {/* E-posta doğrulama bağlantısı oturumdan bağımsızdır. */}
      <Route path="/eposta-dogrula" element={<VerifyEmailPage />} />
      {/* Faz 2 admin (#551): ayrı giriş, zorunlu 2FA, ayrı kabuk. */}
      <Route path="/admin/giris" element={<AdminPublicOnly><AdminLoginPage /></AdminPublicOnly>} />
      <Route path="/admin/2fa" element={<RequireAdminMfaStep step="required"><AdminTotpPage /></RequireAdminMfaStep>} />
      <Route path="/admin/2fa-kurulum" element={<RequireAdminMfaStep step="enroll" whenDone={<RecoveryCodesLostScreen />}><AdminEnrollPage /></RequireAdminMfaStep>} />
      <Route path="/admin" element={<RequireAdmin><AdminShell /></RequireAdmin>}>
        <Route index element={<MetricsPage />} />
        <Route path="onaylar" element={<ApprovalsPage />} />
        <Route path="kullanicilar" element={<UsersPage />} />
        <Route path="sikayetler" element={<ReportsPage />} />
        <Route path="yorumlar" element={<ReviewsModerationPage />} />
        <Route path="yer-talepleri" element={<PlaceRequestsPage />} />
        <Route path="loglar" element={<LogsPage />} />
        <Route path="abonelikler" element={<SubscriptionsPage />} />
        <Route path="hesap-guvenligi" element={<AdminSecurityPage />} />
        <Route path="*" element={<AdminNotFoundPage />} />
      </Route>
      <Route path="/basvuru-durumu" element={<RequireSession><RequireVerifiedEmail><ApplicationStatusPage /></RequireVerifiedEmail></RequireSession>} />
      <Route element={<RequireSession><RequireVerifiedEmail><RequireApproved><AppShell /></RequireApproved></RequireVerifiedEmail></RequireSession>}>
        <Route index element={<OverviewPage />} />
        <Route path="rezervasyonlar" element={<ReservationsPage />} />
        <Route path="rezervasyonlar/:id" element={<ReservationDetailPage />} />
        <Route path="doluluk" element={<OccupancyPage />} />
        <Route path="bildirimler" element={<NotificationsPage />} />
        <Route path="bilgiler" element={<InfoPage />} />
        <Route path="saatler" element={<HoursPage />} />
        <Route path="menu" element={<MenuPage />} />
        <Route path="fotograflar" element={<PhotosPage />} />
        <Route path="yorumlar" element={<ReviewsPage />} />
        <Route path="indirim" element={<DiscountPage />} />
        <Route path="kampanya" element={<CampaignPage />} />
        <Route path="analitik" element={<AnalyticsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  const bootstrap = useSessionStore((s) => s.bootstrap);
  useEffect(() => { bootstrap(); }, [bootstrap]);
  return (
    <>
      <AppRoutes />
      <ToastRegion />
    </>
  );
}
