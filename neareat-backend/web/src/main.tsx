import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import App from './App';
import { configureApi } from './api/client';
import { useSessionStore } from './store/sessionStore';
import { useCountsStore } from './store/countsStore';
import { useAdminCountsStore } from './store/adminCountsStore';
import { applySavedTheme } from './utils/theme';
import './styles/eatlas-web.css';
import './styles/app.css';

applySavedTheme();

// Korumalı bir istek 401 alırsa (oturum süresi doldu / başka sekmede çıkış): yerel oturumu
// düşür; RequireSession aynı sayfayı `donus` parametresiyle girişe yönlendirir.
configureApi({
  onUnauthorized: () => {
    if (useSessionStore.getState().status === 'authenticated') {
      useCountsStore.getState().reset();
      useAdminCountsStore.getState().reset();
      useSessionStore.getState().clear('expired');
    }
  },
  // #547: admin isteği 2FA doğrulanmamış oturumla geldi → oturumun gerçek `mfa` durumunu
  // çek; `RequireAdmin` kurulum ya da TOTP ekranına (kaldığı sayfayla) götürür.
  onMfaRequired: () => {
    const s = useSessionStore.getState();
    if (s.status !== 'authenticated') return;
    s.refresh().then(() => {
      if (useSessionStore.getState().mfa === 'none') useSessionStore.getState().setMfa('required');
    }).catch(() => useSessionStore.getState().setMfa('required'));
  },
  // Kullanıcı kararı: doğrulanmamış restoran → engelleyici doğrulama ekranı.
  onEmailNotVerified: () => useSessionStore.getState().markEmailUnverified(),
});

// Data router: `useBlocker` (kaydedilmemiş değişiklik uyarısı) için gerekli.
const router = createBrowserRouter([{ path: '*', element: <App /> }], { basename: '/panel' });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
