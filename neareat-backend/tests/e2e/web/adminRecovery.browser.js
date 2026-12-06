'use strict';

/**
 * YOLCULUK (#556 senaryo 2): kurtarma koduyla giriş. 2FA'sı kurulu admin (kayıt API ile
 * sahne hazırlığı) tarayıcıda şifre → "Kurtarma kodu kullan" → panel; kalan kod sayısı
 * düşer; aynı kod ikinci girişte reddedilir.
 *
 * `/api/admin/login*` bütçesi: kayıt 4 + tarayıcı girişi 2 + ikinci giriş 2 = 8 (sınır 10).
 */

const PORT = Number(process.env.E2E_ADMIN_RECOVERY_PORT || 3919);
const ORIGIN = `http://localhost:${PORT}`;
process.env.PUBLIC_WEB_ORIGIN = ORIGIN;

const app = require('../../../src/app');
const { createAdmin } = require('../factories');
const {
  startPanel, stopPanel, withArtifacts, rawClient, sessionCookie, enrollAdminViaApi, adminPasswordStep,
} = require('./adminHelpers');

const raw = rawClient(app, ORIGIN);
let env;

beforeAll(async () => { env = await startPanel(app, PORT); });
afterAll(async () => { await stopPanel(env); });

describe('Admin web: kurtarma koduyla giriş', () => {
  it('kurtarma kodu bir kez kabul edilir, kalan sayı düşer, ikinci kullanımda reddedilir', async () => {
    const { admin, password } = await createAdmin(app, { password: 'Admin1234!' });
    const { recoveryCodes } = await enrollAdminViaApi(raw, { email: admin.email, password });
    expect(recoveryCodes).toHaveLength(10);
    const code = recoveryCodes[0];

    const context = await env.browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await withArtifacts('admin-recovery', context, page, async () => {
      // ── Şifre → TOTP ekranı → "Kurtarma kodu kullan"
      await adminPasswordStep(page, ORIGIN, admin.email, password);
      await page.waitForURL(/\/panel\/admin\/2fa(\?|$)/);
      await page.getByRole('button', { name: 'Kurtarma kodu kullan' }).click();
      // Karşılaştırma büyük/küçük harf ve tire duyarsız: kullanıcı kodu küçük harfle girer
      await page.getByLabel('Kurtarma kodu').fill(code.toLowerCase());
      await page.getByRole('button', { name: 'Kurtarma koduyla gir' }).click();
      await page.waitForURL(/\/panel\/admin\/?$/);
      await page.getByRole('navigation', { name: 'Yönetici paneli' }).waitFor();

      // Kalan kod sayısı (sunucu) 9
      const cookie = await sessionCookie(context);
      const summary = await raw('GET', '/api/admin/mfa', { cookie });
      expect(summary.status).toBe(200);
      expect(summary.body.recoveryCodesRemaining).toBe(9);

      // ── Çıkış → aynı kodla tekrar giriş → ret, oturum açılmaz
      await page.getByRole('button', { name: 'Çıkış', exact: true }).click();
      await page.waitForURL(/\/panel\/admin\/giris/);
      await adminPasswordStep(page, ORIGIN, admin.email, password);
      await page.waitForURL(/\/panel\/admin\/2fa(\?|$)/);
      await page.getByRole('button', { name: 'Kurtarma kodu kullan' }).click();
      await page.getByLabel('Kurtarma kodu').fill(code);
      await page.getByRole('button', { name: 'Kurtarma koduyla gir' }).click();
      await page.getByText(/daha önce kullanılmış/).first().waitFor();
      expect(page.url()).toMatch(/\/panel\/admin\/2fa/);
      const halfCookie = await sessionCookie(context);
      const gated = await raw('GET', '/api/admin/stats', { cookie: halfCookie });
      expect(gated.status).toBe(403);
      expect(gated.body.code).toBe('MFA_REQUIRED');
    });
    await context.close();
  });
});
