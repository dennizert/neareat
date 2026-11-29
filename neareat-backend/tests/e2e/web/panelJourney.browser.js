'use strict';

/**
 * YOLCULUK (#533): restoran sahibi web panelinde giriş yapar → bekleyen rezervasyonu
 * onaylar → çıkış yapar. GERÇEK tarayıcı (Chromium, playwright-core), GERÇEK Postgres ve
 * Express'in `/panel` altından servis ettiği DERLENMİŞ panel (`web/dist`) — geliştirme
 * sunucusu değil.
 *
 * Arayüzsüz yolculuklardan (`journeys/*.e2e.js`) farkı: oradaki istemci mobilin servis
 * katmanının aynasıdır; burada ise kullanıcının gerçekten gördüğü ekran sürülür. Çerez
 * oturumu, CSRF token'ı ve Origin kontrolü ancak gerçek bir tarayıcıyla uçtan uca
 * doğrulanabilir (çerez `__Host-` önekli + HttpOnly; JS okuyamaz, tarayıcı yönetir).
 *
 * Ön koşullar (fabrika): onaylı restoran + o restorana kullanıcı tarafından (mobil
 * istemciyle, API üzerinden) oluşturulmuş PENDING rezervasyon. Yolculuğun konusu olan
 * adımlar (giriş, onay, çıkış) tarayıcıda yapılır.
 *
 * Yerelde: tests/e2e/README.md → "Web paneli E2E".
 */

const fs = require('fs');
const path = require('path');

// PUBLIC_WEB_ORIGIN uygulama YÜKLENMEDEN önce ayarlanmalı: CORS izin listesi app.js
// yüklenirken kurulur (Origin kontrolü ise her istekte env'den okunur).
const PORT = Number(process.env.E2E_WEB_PORT || 3917);
const ORIGIN = `http://localhost:${PORT}`;
process.env.PUBLIC_WEB_ORIGIN = ORIGIN;

const request = require('supertest');
const { chromium } = require('playwright-core');
const app = require('../../../src/app');
const prisma = require('../../../src/utils/prisma');
const { createUser, createRestaurant, futureDate } = require('../factories');

const DIST_INDEX = path.join(__dirname, '..', '..', '..', 'web', 'dist', 'index.html');
const ARTIFACT_DIR = path.join(__dirname, 'artifacts');
const OWNER_PASSWORD = 'Test1234!'; // factories.createRestaurant ile aynı

let server;
let browser;

beforeAll(async () => {
  if (!fs.existsSync(DIST_INDEX)) {
    throw new Error(
      'Derlenmiş web paneli bulunamadı (web/dist/index.html). Önce `npm run build` çalıştırın — ' +
      'bu yolculuk geliştirme sunucusunu değil, Express\'in servis ettiği derlemeyi test eder.',
    );
  }
  await new Promise((resolve, reject) => {
    server = app.listen(PORT, '127.0.0.1', resolve);
    server.on('error', reject);
  });
  browser = await chromium.launch({
    // Yerelde kurulu Chrome ile koşmak için: E2E_BROWSER_CHANNEL=chrome
    ...(process.env.E2E_BROWSER_CHANNEL && { channel: process.env.E2E_BROWSER_CHANNEL }),
  });
});

afterAll(async () => {
  if (browser) await browser.close();
  if (server) {
    // fetch (undici) keep-alive soketleri açık kalırsa Jest çıkamaz → hepsini kapat.
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

/**
 * Çerezli ham API isteği — tarayıcının oturum çerezini "çalınmış" gibi dışarıdan kullanır.
 * supertest (fetch değil): undici'nin keep-alive havuzu Jest'in çıkışını geciktiriyordu.
 */
async function rawRequest(method, urlPath, { cookie, csrf, body } = {}) {
  let req = request(app)[method.toLowerCase()](urlPath).set('Origin', ORIGIN);
  if (cookie) req = req.set('Cookie', cookie);
  if (csrf) req = req.set('X-CSRF-Token', csrf);
  const res = body ? await req.send(body) : await req;
  return { status: res.status, body: res.body };
}

/**
 * Başarısızlıkta ekran görüntüsü + Playwright izi `tests/e2e/web/artifacts/`e yazılır;
 * CI bu klasörü artefakt olarak saklar.
 */
async function withArtifacts(name, context, page, fn) {
  await context.tracing.start({ screenshots: true, snapshots: true });
  try {
    await fn();
    await context.tracing.stop();
  } catch (err) {
    fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, `${name}.png`), fullPage: true }).catch(() => {});
    await context.tracing.stop({ path: path.join(ARTIFACT_DIR, `${name}-trace.zip`) }).catch(() => {});
    throw err;
  }
}

/** Kontrollü input'un değeri (React effect'iyle) dolana kadar bekler. */
async function waitForValue(locator, expected, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let value;
  while (Date.now() < deadline) {
    value = await locator.inputValue();
    if (value === expected) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Beklenen değer "${expected}", gerçekleşen "${value}"`);
}

async function fillLogin(page, email, password) {
  await page.goto(`${ORIGIN}/panel/giris`);
  await page.getByLabel('E-posta').fill(email);
  await page.getByLabel('Şifre', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
}

describe('Web paneli: giriş → rezervasyon onayı → çıkış', () => {
  it('restoran sahibi bekleyen talebi panelden onaylar; çıkıştan sonra eski oturum geçersizdir', async () => {
    // ── Ön koşul: onaylı restoran + kullanıcının MOBİL istemciyle açtığı PENDING talep
    const { owner, profile, client: restaurantMobile } = await createRestaurant(app, { seatCapacity: 40 });
    const { user: guest, client: guestMobile } = await createUser(app, { starCount: 120 });
    const created = await guestMobile.reservations.create({
      placeId: profile.placeId, date: futureDate(5), time: '20:00', guestCount: 4,
    });
    expect(created.status).toBe('PENDING');

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();

    await withArtifacts('panel-journey', context, page, async () => {
      // ── Negatif: USER hesabı web paneline giremez (genel mesaj, oturum çerezi yok)
      await fillLogin(page, guest.email, 'Test1234!');
      await page.getByText('E-posta veya şifre hatalı.').waitFor();
      expect((await context.cookies()).some((c) => c.name === '__Host-eatlas_sid')).toBe(false);

      // ── Giriş → genel bakış: bekleyen talep 1
      await fillLogin(page, owner.email, OWNER_PASSWORD);
      await page.waitForURL(/\/panel\/?$/);
      const pendingStat = page.locator('.stat').filter({ hasText: 'Bekleyen talep' });
      await pendingStat.locator('.stat-value', { hasText: '1' }).waitFor();

      const sessionCookie = (await context.cookies()).find((c) => c.name === '__Host-eatlas_sid');
      expect(sessionCookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax' });
      const cookieHeader = `${sessionCookie.name}=${sessionCookie.value}`;

      // ── Rezervasyonlar → Bekleyen → Onayla (varsayılan koltuk = kişi sayısı)
      await pendingStat.click();
      await page.waitForURL(/\/panel\/rezervasyonlar/);
      await page.getByRole('tab', { name: /Bekleyen/, selected: true }).waitFor();
      const row = page.getByRole('row').filter({ hasText: guest.displayName });
      await row.getByRole('button', { name: 'Onayla' }).click();

      const dialog = page.getByRole('dialog');
      const seats = dialog.getByLabel('Rezerve koltuk');
      await waitForValue(seats, '4');
      await dialog.getByRole('button', { name: 'Onayla' }).click();
      await dialog.waitFor({ state: 'hidden' });

      // Satır Onaylı sekmesinde
      await page.getByRole('tab', { name: /Onaylı/ }).click();
      await page.getByRole('row').filter({ hasText: guest.displayName }).waitFor();

      // DB: CONFIRMED + reservedSeats girilen değer
      const saved = await prisma.reservation.findUnique({ where: { id: created.id } });
      expect(saved.status).toBe('CONFIRMED');
      expect(saved.reservedSeats).toBe(4);

      // ── Negatif: geçerli çerez ama CSRF başlığı YOK → 403 (durum değişmez)
      const noCsrf = await rawRequest('PUT', `/api/reservations/${created.id}/status`, {
        cookie: cookieHeader, body: { status: 'REJECTED', rejectionReason: 'csrf denemesi' },
      });
      expect(noCsrf.status).toBe(403);
      expect(noCsrf.body.code).toBe('CSRF_INVALID');
      expect((await prisma.reservation.findUnique({ where: { id: created.id } })).status).toBe('CONFIRMED');

      // ── Çıkış → giriş ekranı; geri tuşu paneli göstermez
      await page.getByRole('button', { name: 'Çıkış', exact: true }).click();
      await page.waitForURL(/\/panel\/giris/);
      await page.goBack();
      await page.waitForURL(/\/panel\/giris/);
      await page.getByRole('button', { name: 'Giriş yap' }).waitFor();

      // Eski çerezle API isteği 401
      const afterLogout = await rawRequest('GET', '/api/reservations/restaurant', { cookie: cookieHeader });
      expect(afterLogout.status).toBe(401);
    });

    // ── Aynı koşuda mobil Bearer akışı etkilenmedi
    const mobileList = await restaurantMobile.reservations.getForRestaurant();
    expect(mobileList.map((r) => [r.id, r.status])).toContainEqual([created.id, 'CONFIRMED']);

    await context.close();
  });
});
