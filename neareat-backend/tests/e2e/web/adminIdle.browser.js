'use strict';

/**
 * YOLCULUK (#556 senaryo 4): admin oturumunun boşta kalma süresi dolar → sonraki işlemde
 * giriş ekranı ("oturumunuz sona erdi"), girişten sonra kaldığı sayfaya dönüş parametresi.
 *
 * Süre kısa env ile: `WEB_SESSION_ADMIN_IDLE_MINUTES=0.1` (6 sn). Değer her istekte okunur,
 * bu yüzden uygulama yüklendikten sonra da ayarlanabilir; yine de yüklemeden önce ayarlanır.
 * Zaman enjeksiyonu yok — oturum gerçekten boşta kalır. Bu dosyadaki tek senaryo budur
 * (kısa süre başka senaryoları etkilemesin).
 *
 * Ayrıca: rozet yoklaması (`GET /api/admin/badge-counts`) oturumu uzatmaz — boşta süre
 * dolarken yoklama yapılsa bile oturum düşer.
 */

const PORT = Number(process.env.E2E_ADMIN_IDLE_PORT || 3920);
const ORIGIN = `http://localhost:${PORT}`;
process.env.PUBLIC_WEB_ORIGIN = ORIGIN;
const IDLE_SECONDS = 6;
process.env.WEB_SESSION_ADMIN_IDLE_MINUTES = String(IDLE_SECONDS / 60);

const app = require('../../../src/app');
const { createAdmin } = require('../factories');
const {
  totp, startPanel, stopPanel, withArtifacts, rawClient, sessionCookie,
  enrollAdminViaApi, adminPasswordStep,
} = require('./adminHelpers');

const raw = rawClient(app, ORIGIN);
let env;

beforeAll(async () => { env = await startPanel(app, PORT); });
afterAll(async () => {
  delete process.env.WEB_SESSION_ADMIN_IDLE_MINUTES;
  await stopPanel(env);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('Admin web: boşta kalma', () => {
  it('boşta süre dolunca sonraki işlem giriş ekranına götürür; rozet yoklaması oturumu uzatmaz', async () => {
    const { admin, password } = await createAdmin(app, { password: 'Admin1234!' });
    const { secret } = await enrollAdminViaApi(raw, { email: admin.email, password });

    const context = await env.browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await withArtifacts('admin-idle', context, page, async () => {
      await adminPasswordStep(page, ORIGIN, admin.email, password);
      await page.waitForURL(/\/panel\/admin\/2fa(\?|$)/);
      // Kayıtta kullanılan adım yeniden kabul edilmez (tekrar koruması). 30 sn beklemek yerine
      // BİR SONRAKİ adımın kodu girilir: sunucu ±1 adım tolerans tanır ve bu adım kullanılandan
      // yenidir. (Beklemek 6 sn'lik boşta süresini de aşardı.)
      await page.getByLabel('Doğrulama kodu').fill(totp(secret, Date.now() + 30_000));
      await page.waitForURL(/\/panel\/admin\/?$/);
      await page.getByRole('navigation', { name: 'Yönetici paneli' }).waitFor();
      const cookie = await sessionCookie(context);

      // Boşta kalırken rozet yoklaması: süre dolmadan önce çağrılır, oturumu uzatmamalı
      await sleep((IDLE_SECONDS * 1000) / 2);
      expect((await raw('GET', '/api/admin/badge-counts', { cookie })).status).toBe(200);
      await sleep((IDLE_SECONDS * 1000) / 2 + 1500);
      expect((await raw('GET', '/api/admin/badge-counts', { cookie })).status).toBe(401);

      // Kullanıcı işlem yapar → giriş ekranı + "oturumunuz sona erdi" + dönüş parametresi
      await page.getByRole('link', { name: 'Kullanıcılar' }).click();
      await page.waitForURL(/\/panel\/admin\/giris/);
      await page.getByText('Oturumunuz sona erdi.').waitFor();
      expect(decodeURIComponent(page.url())).toContain('donus=/admin/kullanicilar');
    });
    await context.close();
  });
});
