import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { AppRoutes } from '../App';
import { LocationProbe } from './render';
import { useSessionStore } from '../store/sessionStore';
import type { MfaState, SessionUser, WebSessionPayload } from '../types';

export const ADMIN_USER: SessionUser = { id: 'adm1', email: 'yonetici@eatlastr.com', displayName: 'Deniz E.', role: 'ADMIN' };

export function signInAdmin(mfa: MfaState = 'none') {
  useSessionStore.setState({ status: 'authenticated', user: ADMIN_USER, restaurant: null, mfa, absoluteExpiresAt: null, notice: null });
}

export const adminSession = (mfa: MfaState): WebSessionPayload => ({ user: ADMIN_USER, csrfToken: 'csrf', mfa });

/** Tüm uygulama rotaları (korumalar dahil) + konum sondası. */
export function renderApp(initial: string) {
  const router = createMemoryRouter(
    [{ path: '*', element: <><AppRoutes /><LocationProbe /></> }],
    { initialEntries: [initial] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}
