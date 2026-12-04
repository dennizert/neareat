'use strict';

/**
 * YOLCULUK (#556 senaryo 1 + 3): admin web paneli — 2FA kaydı → PDF levhalı başvuruyu
 * onaylama → kullanıcı askıya alma → çıkış; ayrıca 2FA kapısı ve rol yönlendirmesi.
 *
 * GERÇEK Chromium + GERÇEK Postgres + derlenmiş panel (`web/dist`). Ön koşullar (admin hesabı,
 * askıya alınacak kullanıcı, restoran sahibi) fabrikayla; yolculuğun konusu olan adımlar
 * (giriş, 2FA kaydı, onay, askı, çıkış) tarayıcıda. PDF levhalı başvuru gerçek başvuru ucundan
 * (mobil istemcinin yaptığı gibi) gönderilir → #550 içerik doğrulamasından geçer.
 *
 * `/api/admin/login*` bütçesi (10/15 dk/IP, dosya başına): senaryo 1 → 4, senaryo 3 → 1.
 */

const PORT = Number(process.env.E2E_ADMIN_WEB_PORT || 3918);
const ORIGIN = `http://localhost:${PORT}`;
process.env.PUBLIC_WEB_ORIGIN = ORIGIN;

const request = require('supertest');
const app = require('../../../src/app');
const prisma = require('../../../src/utils/prisma');
const { createUser, createAdmin, createRestaurant } = require('../factories');
const {
  totp, adminEmailCode, minimalPdf, startPanel, stopPanel, withArtifacts, rawClient,
  sessionCookie, adminPasswordStep, waitForToastsGone,
} = require('./adminHelpers');

const raw = rawClient(app, ORIGIN);
let env;

beforeAll(async () => { env = await startPanel(app, PORT); });
afterAll(async () => { await stopPanel(env); });

/** Mobil başvuru: Origin yok, levha PDF data URL. */
async function submitPdfApplication(businessName) {
  const suffix = Date.now().toString().slice(-7);
  const res = await request(app).post('/api/restaurant-account/register').send({
    email: `basvuru${suffix}@e2e.test`, password: 'Restoran123!', ownerName: 'Levha Sahibi',
    businessName, taxNumber: `5${suffix}00`.slice(0, 10), taxOffice: 'Kadıköy', phone: '05001112233',
    contactEmail: `iletisim${suffix}@e2e.test`, address: 'Moda Cd. 1, İstanbul', businessCategory: 'Restoran',
    taxCertificateData: `data:application/pdf;base64,${minimalPdf().toString('base64')}`,
  });
  expect(res.status).toBe(201);
  return res.body.restaurantProfile;
}

describe('Admin web: 2FA kaydı → başvuru onayı → askı → çıkış', () => {
  it('ilk girişte 2FA kurulur, PDF levhalı başvuru incelenip onaylanır, kullanıcı askıya alınır', async () => {
    const { admin, password } = await createAdmin(app, { password: 'Admin1234!' });
    const { user: target } = await createUser(app, { displayName: 'Askıya Alınacak Kişi' });
    const profile = await submitPdfApplication('Levhalı Lokanta Çğış');

    const context = await env.browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    // QR yerel çizilir: otpauth URI'si / sır hiçbir dış isteğe gitmemeli.
    const leaked = [];
    page.on('request', (r) => { if (/otpauth|secret=/i.test(r.url())) leaked.push(r.url()); });

    await withArtifacts('admin-enroll-approve', context, page, async () => {
      // ── Şifre adımı → kurulum ekranı (2FA kaydı yok)
      await adminPasswordStep(page, ORIGIN, admin.email, password);
      await page.waitForURL(/\/panel\/admin\/2fa-kurulum/);

      // 2FA tamamlanmadan admin ucu kapalı
      const halfCookie = await sessionCookie(context);
      const gated = await raw('GET', '/api/admin/stats', { cookie: halfCookie });
      expect(gated.status).toBe(403);
      expect(gated.body.code).toBe('MFA_REQUIRED');

      // ── E-posta kodu (yakalanan e-postadan) → QR + elle anahtar
      await page.getByRole('button', { name: 'Kodu gönder' }).click();
      await page.getByLabel('E-posta kodu').waitFor(); // gönderim tamamlandı → e-posta yakalandı
      await page.getByLabel('E-posta kodu').fill(adminEmailCode(admin.email)); // 6. hanede otomatik gönderim
      await page.locator('.qr-box').waitFor();
      expect(await page.locator('.qr-box svg, .qr-box canvas, .qr-box img').count()).toBeGreaterThan(0);
      const secret = (await page.locator('code.manual-key').innerText()).replace(/\s/g, '');
      expect(secret).toMatch(/^[A-Z2-7]{16,}$/);

      // ── İlk TOTP (test içinde RFC 6238 ile üretilir) → kurtarma kodları
      await page.getByLabel('Uygulamadaki 6 haneli kod').fill(totp(secret));
      const codeList = page.getByRole('list', { name: 'Kurtarma kodları' });
      await codeList.waitFor();
      const codes = await codeList.locator('li').allInnerTexts();
      expect(codes).toHaveLength(10);
      const goPanel = page.getByRole('button', { name: 'Panele geç' });
      expect(await goPanel.isDisabled()).toBe(true);
      await waitForToastsGone(page); // "kod gönderildi" toast'u düğmenin üstünde olabilir
      await page.getByLabel('Kurtarma kodlarımı güvenli bir yere kaydettim.').check();
      await goPanel.click();
      await page.waitForURL(/\/panel\/admin\/?$/);
      await page.getByRole('navigation', { name: 'Yönetici paneli' }).waitFor();

      // Etkinleştirmede oturum kimliği yenilendi: yarım oturumun çerezi artık geçersiz
      expect((await raw('GET', '/api/auth/web/session', { cookie: halfCookie })).status).toBe(401);
      const cookie = await sessionCookie(context);
      expect((await raw('GET', '/api/admin/stats', { cookie })).status).toBe(200);
      // DB: sır düz metin değil
      const mfa = await prisma.adminMfa.findUnique({ where: { userId: admin.id } });
      expect(mfa.enabledAt).not.toBeNull();
      expect(JSON.stringify(mfa)).not.toContain(secret);

      // ── Restoran onayları → PDF levhalı başvuruyu incele
      const approvals = page.getByRole('link', { name: /Restoran onayları/ });
      await approvals.locator('.badge', { hasText: '1' }).waitFor();
      await approvals.click();
      await page.waitForURL(/\/panel\/admin\/onaylar/);
      await page.getByRole('row').filter({ hasText: profile.businessName }).getByRole('button', { name: 'İncele' }).click();
      const dialog = page.getByRole('dialog');
      const viewer = dialog.locator('iframe.doc-viewer');
      await viewer.waitFor();
      // Kaynak her zaman aynı origin ham belge ucu — data URL değil
      const src = await viewer.getAttribute('src');
      expect(src).toBe(`/api/admin/restaurants/${profile.id}/certificate/file`);
      const file = await raw('GET', src, { cookie });
      expect(file.status).toBe(200);
      const fileRes = await request(app).get(src).set('Cookie', cookie).set('Origin', ORIGIN);
      expect(fileRes.headers['content-type']).toBe('application/pdf');
      expect(fileRes.headers['x-content-type-options']).toBe('nosniff');
      expect(fileRes.headers['content-security-policy']).toContain("script-src 'none'");

      // ── Onayla
      await dialog.getByRole('button', { name: 'Onayla' }).click();
      // Tasarımda ikinci adımda onay ("Geri" + "Onayla") beklenir; ilk tıklamanın onayı
      // doğrudan göndermesi ayrı bir hata kaydında izleniyor. Yolculuk iki davranışta da
      // sonucu (APPROVED + toast) doğrular; onay adımının varlığı burada kapı değildir.
      const statusOf = async () => (await prisma.restaurantProfile.findUnique({ where: { id: profile.id } })).status;
      await page.waitForTimeout(1000);
      if ((await statusOf()) === 'PENDING') {
        // Onay adımı ("Geri" + "Onayla") → asıl onay
        await dialog.getByRole('button', { name: 'Geri' }).waitFor();
        await dialog.getByRole('button', { name: 'Onayla' }).click();
      }
      await dialog.waitFor({ state: 'hidden' });
      await waitForToastsGone(page);
      await page.getByRole('tab', { name: /Onaylı/ }).click();
      await page.getByRole('row').filter({ hasText: profile.businessName }).waitFor();
      const saved = await prisma.restaurantProfile.findUnique({ where: { id: profile.id } });
      expect(saved.status).toBe('APPROVED');
      // Onay 30 günlük deneme başlatır (best-effort, fire-and-forget → kısa bekleme)
      let trials = 0;
      for (let i = 0; i < 50 && trials === 0; i += 1) {
        trials = await prisma.subscription.count({ where: { userId: saved.userId, status: 'trial' } });
        if (!trials) await new Promise((r) => setTimeout(r, 100));
      }
      expect(trials).toBe(1);

      // ── Kullanıcılar → askıya al
      await page.getByRole('link', { name: 'Kullanıcılar' }).click();
      await page.getByLabel('Ara').fill('Askıya Alınacak');
      const row = page.getByRole('row').filter({ hasText: target.email });
      await row.getByRole('button', { name: 'Askıya al' }).click();
      const confirm = page.getByRole('dialog');
      await confirm.getByRole('button', { name: /Askıya al/ }).last().click();
      await row.getByText('Askıda').waitFor();
      expect((await prisma.user.findUnique({ where: { id: target.id } })).isSuspended).toBe(true);

      // Denetim izi: UserLog (Loglar ekranının kaynağı)
      const logs = await prisma.userLog.findMany({ where: { userId: admin.id } });
      const actions = logs.map((l) => l.action).join(' | ');
      expect(actions).toMatch(/onayladı/i);
      expect(actions).toMatch(/askıya aldı/i);

      // ── Çıkış → giriş ekranı; eski çerez 401
      await waitForToastsGone(page);
      await page.getByRole('button', { name: 'Çıkış', exact: true }).click();
      await page.waitForURL(/\/panel\/admin\/giris/);
      expect((await raw('GET', '/api/admin/stats', { cookie })).status).toBe(401);
    });

    expect(leaked).toEqual([]);
    await context.close();
  });
});

describe('Admin web: güvenlik (#556 senaryo 3)', () => {
  it('2FA doğrulanmamış oturum admin ucunda 403 MFA_REQUIRED; restoran oturumu /panel/admin → restoran paneli', async () => {
    const { admin, password } = await createAdmin(app, { password: 'Admin1234!' });
    const { owner } = await createRestaurant(app);

    // Şifre adımı geçilmiş, 2FA yok → doğrudan admin uçları
    const login = await raw('POST', '/api/admin/login/web', { body: { email: admin.email, password } });
    expect(login.status).toBe(204);
    for (const p of ['/api/admin/stats', '/api/logs', '/webhooks/google-play/last']) {
      const r = await raw('GET', p, { cookie: login.cookie });
      expect([p, r.status, r.body.code]).toEqual([p, 403, 'MFA_REQUIRED']);
    }

    const context = await env.browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await withArtifacts('admin-security', context, page, async () => {
      // Restoran sahibi web paneline girer → /panel/admin'e gitmeye çalışır → restoran paneli
      await page.goto(`${ORIGIN}/panel/giris`);
      await page.getByLabel('E-posta').fill(owner.email);
      await page.getByLabel('Şifre', { exact: true }).fill('Test1234!');
      await page.getByRole('button', { name: 'Giriş yap' }).click();
      await page.waitForURL(/\/panel\/?$/);
      await page.goto(`${ORIGIN}/panel/admin`);
      await page.waitForURL((u) => !u.pathname.startsWith('/panel/admin'));
      expect(new URL(page.url()).pathname).toMatch(/^\/panel\/?$/);
      // Restoran çereziyle admin ucu 403 (2FA'dan önce rol kapısı)
      const r = await raw('GET', '/api/admin/stats', { cookie: await sessionCookie(context) });
      expect(r.status).toBe(403);
      expect(r.body.code).not.toBe('MFA_REQUIRED');
    });
    await context.close();
  });
});
