'use strict';

/**
 * Admin web E2E (#556) ortak yardımcıları. Dosya adı `.browser.js` ile bitmediği için
 * `jest.e2e-web.config.js` bunu test dosyası saymaz.
 *
 * KURAL — TOTP kodu test içinde, uygulamanın kendi `utils/totp.js`'i KULLANILMADAN üretilir
 * (RFC 6238, SHA-1, 30 sn, 6 hane). Ürün kodunu kendi kendine doğrulamak döngüsel olurdu: bir
 * hata hem üretici hem doğrulayıcıda aynı anda bulunur ve test yine geçerdi. Sabit kod, saat
 * dondurma ya da doğrulamayı atlatan bir test kapısı YOK.
 *
 * HIZ LİMİTİ — `/api/admin/login*` öneki (şifre adımı + bütün 2FA uçları) IP başına 15 dk'da
 * 10 istekle sınırlı (`adminLoginLimiter`) ve Jest sayacı dosya başına sıfırlar. Bu yüzden her
 * yolculuk dosyası bu uçlara en çok ~8 istek atacak şekilde bölündü.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { chromium } = require('playwright-core');
const { lastEmailTo } = require('../setup/externals');

const DIST_INDEX = path.join(__dirname, '..', '..', '..', 'web', 'dist', 'index.html');
const ARTIFACT_DIR = path.join(__dirname, 'artifacts');

/** RFC 4648 base32 → Buffer. */
function base32Decode(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of input.replace(/[\s=]/g, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error(`Geçersiz base32 karakteri: ${ch}`);
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** RFC 6238 TOTP (SHA-1, 30 sn, 6 hane) — bağımsız uygulama. */
function totp(secretBase32, timeMs = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(timeMs / 1000 / 30)));
  const h = crypto.createHmac('sha1', base32Decode(secretBase32)).update(counter).digest();
  const offset = h[h.length - 1] & 0x0f;
  return String((h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** `otpauth://totp/...?secret=XXX` → sır. */
function secretFromOtpauth(uri) {
  const secret = new URL(uri).searchParams.get('secret');
  if (!secret) throw new Error(`otpauth URI'sinde secret yok: ${uri}`);
  return secret;
}

/** Yakalanan "Eatlas yönetici doğrulama kodu" e-postasındaki 6 haneli kod. */
function adminEmailCode(email) {
  const mail = lastEmailTo(email);
  if (!mail) throw new Error(`${email} adresine e-posta gitmedi`);
  const strong = mail.html.match(/letter-spacing:4px">(\d{6})</);
  const any = mail.html.replace(/<[^>]+>/g, ' ').match(/\b(\d{6})\b/);
  const code = strong?.[1] || any?.[1];
  if (!code) throw new Error('E-postada 6 haneli kod bulunamadı');
  return code;
}

/** Testte üretilen en küçük geçerli PDF (tek sayfa, metin). */
function minimalPdf(text = 'VERGI LEVHASI E2E') {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
  ];
  const stream = `BT /F1 16 Tf 20 100 Td (${text}) Tj ET`;
  objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function assertPanelBuilt() {
  if (!fs.existsSync(DIST_INDEX)) {
    throw new Error(
      'Derlenmiş web paneli bulunamadı (web/dist/index.html). Önce `npm run build` çalıştırın — ' +
      'bu yolculuk geliştirme sunucusunu değil, Express\'in servis ettiği derlemeyi test eder.',
    );
  }
}

/** Uygulamayı gerçek portta dinletir + Chromium açar. */
async function startPanel(app, port) {
  assertPanelBuilt();
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const browser = await chromium.launch({
    ...(process.env.E2E_BROWSER_CHANNEL && { channel: process.env.E2E_BROWSER_CHANNEL }),
  });
  return { server, browser };
}

async function stopPanel({ server, browser } = {}) {
  if (browser) await browser.close();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** Başarısızlıkta ekran görüntüsü + Playwright izi `tests/e2e/web/artifacts/`e. */
async function withArtifacts(name, context, page, fn) {
  await context.tracing.start({ screenshots: true, snapshots: true });
  try {
    await fn();
    await context.tracing.stop();
  } catch (err) {
    fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
    // Süre sınırlı: takılmış bir sayfada artefakt toplamak testi dakikalarca asmasın.
    const bounded = (p) => Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, 15_000))]);
    await bounded(page.screenshot({ path: path.join(ARTIFACT_DIR, `${name}.png`), fullPage: true, timeout: 10_000 }));
    await bounded(context.tracing.stop({ path: path.join(ARTIFACT_DIR, `${name}-trace.zip`) }));
    throw err;
  }
}

/** Çerezli ham API isteği (tarayıcı dışından, supertest). */
function rawClient(app, origin) {
  return async function raw(method, urlPath, { cookie, csrf, body, noOrigin } = {}) {
    let req = request(app)[method.toLowerCase()](urlPath);
    if (!noOrigin) req = req.set('Origin', origin);
    if (cookie) req = req.set('Cookie', cookie);
    if (csrf) req = req.set('X-CSRF-Token', csrf);
    const res = body ? await req.send(body) : await req;
    const setCookie = res.headers['set-cookie']?.find((c) => c.startsWith('__Host-eatlas_sid='));
    return { status: res.status, body: res.body, cookie: setCookie ? setCookie.split(';')[0] : null };
  };
}

async function sessionCookie(context) {
  const c = (await context.cookies()).find((x) => x.name === '__Host-eatlas_sid');
  return c ? `${c.name}=${c.value}` : null;
}

/**
 * Sahne hazırlığı: admin'in 2FA kaydını API üzerinden (tarayıcısız) tamamlar ve sırrı +
 * kurtarma kodlarını döndürür. Kurtarma kodu / boşta kalma yolculuklarının ön koşuludur;
 * kaydın kendisi `adminEnrollApprove.browser.js`'te tarayıcıda sürülür.
 * `/api/admin/login*` bütçesinden 4 istek harcar.
 */
async function enrollAdminViaApi(raw, { email, password }) {
  const login = await raw('POST', '/api/admin/login/web', { body: { email, password } });
  if (login.status !== 204) throw new Error(`admin web girişi ${login.status}`);
  let cookie = login.cookie;
  const s = await raw('GET', '/api/auth/web/session', { cookie });
  const csrf = s.body.csrfToken;
  const start = await raw('POST', '/api/admin/login/web/mfa/enroll/start', { cookie, csrf, body: {} });
  if (start.status !== 200) throw new Error(`enroll/start ${start.status} ${JSON.stringify(start.body)}`);
  const confirm = await raw('POST', '/api/admin/login/web/mfa/enroll/confirm', { cookie, csrf, body: { emailCode: adminEmailCode(email) } });
  if (confirm.status !== 200) throw new Error(`enroll/confirm ${confirm.status}`);
  const secret = secretFromOtpauth(confirm.body.otpauthUri);
  const activate = await raw('POST', '/api/admin/login/web/mfa/enroll/activate', { cookie, csrf, body: { code: totp(secret) } });
  if (activate.status !== 200) throw new Error(`enroll/activate ${activate.status} ${JSON.stringify(activate.body)}`);
  cookie = activate.cookie || cookie;
  // Bu oturumu kapat: yolculuk tarayıcıda yeni girişle başlar. Oturum kimliği yenilendiği
  // için CSRF token'ı yeni oturumdan okunur.
  const renewed = await raw('GET', '/api/auth/web/session', { cookie });
  await raw('POST', '/api/auth/web/logout', { cookie, csrf: renewed.body.csrfToken });
  return { secret, recoveryCodes: activate.body.recoveryCodes };
}

/**
 * Görünür toast'lar kaybolana kadar bekler (en çok ~5 sn; toast süresi 4 sn). Toast bölgesi
 * ekranın altında birincil düğmelerin (ör. "Panele geç") üstüne binebiliyor ve tıklamayı
 * yakalıyor — bu bekleme olmadan yolculuk aralıklı olarak takılıyordu.
 */
async function waitForToastsGone(page) {
  await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 6000 }).catch(() => {});
}

/** Tarayıcıda admin şifre adımı. */
async function adminPasswordStep(page, origin, email, password) {
  await page.goto(`${origin}/panel/admin/giris`);
  await page.getByLabel('E-posta').fill(email);
  await page.getByLabel('Şifre', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Devam et' }).click();
}

module.exports = {
  totp,
  secretFromOtpauth,
  adminEmailCode,
  minimalPdf,
  startPanel,
  stopPanel,
  withArtifacts,
  rawClient,
  sessionCookie,
  enrollAdminViaApi,
  adminPasswordStep,
  waitForToastsGone,
};
