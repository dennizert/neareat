'use strict';

/**
 * #546 — admin 2FA çekirdeği: kayıt yaşam döngüsü, düz metin sır yok, tekrar koruması,
 * kurtarma kodları, e-posta kodu deneme sınırı, `admin:mfa-reset` / `admin:create`,
 * MFA_ENCRYPTION_KEY doğrulaması ve KVKK cascade.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

process.env.MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');

jest.mock('../../../src/utils/prisma', () => require('../../webTestUtils').createFakePrisma());
jest.mock('../../../src/middleware/securityLogger', () => ({
  logSecurityEvent: jest.fn(),
  EVENTS: new Proxy({}, { get: (_, k) => k }),
}));

const prisma = require('../../../src/utils/prisma');
const { logSecurityEvent } = require('../../../src/middleware/securityLogger');
const { seedUser } = require('../../webTestUtils');
const totp = require('../../../src/utils/totp');
const mfa = require('../../../src/services/adminMfaService');
const ops = require('../../../src/services/adminOpsService');
const webSessions = require('../../../src/services/webSessionService');
const { validateMfaEnv } = require('../../../src/config/validateEnv');
const { HttpError } = require('../../../src/utils/httpError');

const ADMIN = { id: 'adm-1', email: 'admin@eatlas.test', role: 'ADMIN' };
const T0 = 1_900_000_000_000;

async function expectHttp(promise, status, code) {
  const err = await promise.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpError);
  expect(err.status).toBe(status);
  if (code) expect(err.body.code).toBe(code);
}

/** Tam kayıt: e-posta kodu → URI → ilk TOTP. @returns {{ secret: Buffer, codes: string[] }} */
async function enroll(nowMs = T0) {
  const { code } = await mfa.issueEmailCode(ADMIN.id, mfa.PURPOSES.ENROLL);
  const { otpauthUri } = await mfa.confirmEmailCode(ADMIN, code, mfa.PURPOSES.ENROLL);
  const secret = totp.base32Decode(new URL(otpauthUri).searchParams.get('secret'));
  const res = await mfa.activatePendingSecret(ADMIN.id, totp.totpAt(secret, nowMs), mfa.PURPOSES.ENROLL, { nowMs });
  expect(res.ok).toBe(true);
  return { secret, codes: res.recoveryCodes };
}

beforeEach(() => {
  prisma.__users.clear();
  prisma.__sessions.clear();
  prisma.__mfas.clear();
  seedUser(prisma, { ...ADMIN });
  jest.clearAllMocks();
});

describe('kayıt yaşam döngüsü', () => {
  it('kayıt yokken durum "enroll"; etkinleşince "required", oturumda doğrulanınca "none"', async () => {
    expect(await mfa.mfaStatusForSession(ADMIN, {})).toBe('enroll');
    await enroll();
    expect(await mfa.mfaStatusForSession(ADMIN, { mfaVerifiedAt: null })).toBe('required');
    expect(await mfa.mfaStatusForSession(ADMIN, { mfaVerifiedAt: new Date() })).toBe('none');
    expect(await mfa.mfaStatusForSession({ id: 'r', role: 'RESTAURANT' }, {})).toBe('none');
  });

  it('sır DB\'de düz metin değil; 10 kurtarma kodunun yalnızca hash\'i saklanır', async () => {
    const { secret, codes } = await enroll();
    const row = prisma.__mfas.get(ADMIN.id);
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain(totp.base32Encode(secret));
    expect(serialized).not.toContain(secret.toString('base64'));
    expect(serialized).not.toContain(secret.toString('hex'));
    expect(codes).toHaveLength(10);
    expect(row.recoveryCodeHashes).toHaveLength(10);
    for (const c of codes) expect(serialized).not.toContain(c);
    expect(row.pendingSecretEnc).toBeNull();
    expect(row.enabledAt).toBeInstanceOf(Date);
  });

  it('confirm URI\'yi yalnızca bir kez verir (ikinci çağrı 400)', async () => {
    const { code } = await mfa.issueEmailCode(ADMIN.id, mfa.PURPOSES.ENROLL);
    await mfa.confirmEmailCode(ADMIN, code, mfa.PURPOSES.ENROLL);
    await expectHttp(mfa.confirmEmailCode(ADMIN, code, mfa.PURPOSES.ENROLL), 400, 'EMAIL_CODE_INVALID');
  });

  it('e-posta kodu: 5. hatalı denemede geçersizleşir; süresi geçmiş kod 400', async () => {
    const { code } = await mfa.issueEmailCode(ADMIN.id, mfa.PURPOSES.ENROLL);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) {
      await expectHttp(mfa.confirmEmailCode(ADMIN, wrong, mfa.PURPOSES.ENROLL), 400, 'EMAIL_CODE_INVALID');
    }
    await expectHttp(mfa.confirmEmailCode(ADMIN, code, mfa.PURPOSES.ENROLL), 400, 'EMAIL_CODE_INVALID');

    const fresh = await mfa.issueEmailCode(ADMIN.id, mfa.PURPOSES.ENROLL);
    const spy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + mfa.EMAIL_CODE_TTL_MS + 1000);
    await expectHttp(mfa.confirmEmailCode(ADMIN, fresh.code, mfa.PURPOSES.ENROLL), 400, 'EMAIL_CODE_INVALID');
    spy.mockRestore();
  });

  it('etkin 2FA varken ENROLL akışı 409 ve sır değişmez', async () => {
    await enroll();
    const before = prisma.__mfas.get(ADMIN.id).secretEnc;
    await expectHttp(mfa.issueEmailCode(ADMIN.id, mfa.PURPOSES.ENROLL), 409, 'MFA_ALREADY_ENABLED');
    await expectHttp(mfa.confirmEmailCode(ADMIN, '123456', mfa.PURPOSES.ENROLL), 409);
    await expectHttp(mfa.activatePendingSecret(ADMIN.id, '123456', mfa.PURPOSES.ENROLL), 409);
    expect(prisma.__mfas.get(ADMIN.id).secretEnc).toBe(before);
  });

  it('activate ikinci kez çağrılırsa kod vermez (409)', async () => {
    await enroll();
    await expectHttp(mfa.activatePendingSecret(ADMIN.id, '123456', mfa.PURPOSES.ENROLL), 409);
  });

  it('MFA_ENCRYPTION_KEY yoksa ayırt edilebilir 503 MFA_NOT_CONFIGURED, kayıt yazılmaz', async () => {
    const key = process.env.MFA_ENCRYPTION_KEY;
    delete process.env.MFA_ENCRYPTION_KEY;
    try {
      await expectHttp(mfa.issueEmailCode(ADMIN.id, mfa.PURPOSES.ENROLL), 503, 'MFA_NOT_CONFIGURED');
      expect(prisma.__mfas.size).toBe(0);
    } finally {
      process.env.MFA_ENCRYPTION_KEY = key;
    }
  });

  it('anahtar değişince sır çözülemez → 503 MFA_SECRET_UNREADABLE (500 değil)', async () => {
    await enroll();
    const key = process.env.MFA_ENCRYPTION_KEY;
    process.env.MFA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
    try {
      await expectHttp(mfa.verifyUserTotp(ADMIN.id, '123456'), 503, 'MFA_SECRET_UNREADABLE');
    } finally {
      process.env.MFA_ENCRYPTION_KEY = key;
    }
  });
});

describe('TOTP tekrar koruması', () => {
  it('aynı kod ikinci kez, ve kabul edilen adımdan eski kod reddedilir', async () => {
    const { secret } = await enroll(T0);
    const t1 = T0 + 60_000;
    const c1 = totp.totpAt(secret, t1);
    expect(await mfa.verifyUserTotp(ADMIN.id, c1, { nowMs: t1 })).toEqual({ ok: true });
    expect(await mfa.verifyUserTotp(ADMIN.id, c1, { nowMs: t1 })).toEqual({ ok: false, reason: 'replay' });
    // Bir önceki adımın kodu pencere içinde ama kabul edilenden eski → red.
    const older = totp.hotp(secret, totp.stepAt(t1) - 1);
    expect((await mfa.verifyUserTotp(ADMIN.id, older, { nowMs: t1 })).ok).toBe(false);
    // Sonraki adım kabul.
    const t2 = t1 + 30_000;
    expect(await mfa.verifyUserTotp(ADMIN.id, totp.totpAt(secret, t2), { nowMs: t2 })).toEqual({ ok: true });
  });

  it('kayıt sırasında kullanılan ilk kod girişte yeniden kabul edilmez', async () => {
    const { secret } = await enroll(T0);
    expect((await mfa.verifyUserTotp(ADMIN.id, totp.totpAt(secret, T0), { nowMs: T0 })).ok).toBe(false);
  });

  it('paralel iki doğrulamada aynı kod yalnızca bir kez geçer', async () => {
    const { secret } = await enroll(T0);
    const t1 = T0 + 90_000;
    const c = totp.totpAt(secret, t1);
    const results = await Promise.all([
      mfa.verifyUserTotp(ADMIN.id, c, { nowMs: t1 }),
      mfa.verifyUserTotp(ADMIN.id, c, { nowMs: t1 }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe('kurtarma kodları', () => {
  it('bir kod yalnızca bir kez; harf/tire duyarsız; kalan sayı okunur', async () => {
    const { codes } = await enroll();
    const first = await mfa.consumeRecoveryCode(ADMIN.id, codes[0].toLowerCase().replace('-', ''));
    expect(first).toEqual({ ok: true, remaining: 9 });
    expect(await mfa.consumeRecoveryCode(ADMIN.id, codes[0])).toEqual({ ok: false, reason: 'mismatch' });
    expect((await mfa.getMfaSummary(ADMIN.id)).recoveryCodesRemaining).toBe(9);
  });

  it('eşzamanlı iki farklı kod tüketimi birbirini geri getirmez', async () => {
    const { codes } = await enroll();
    await Promise.all([mfa.consumeRecoveryCode(ADMIN.id, codes[1]), mfa.consumeRecoveryCode(ADMIN.id, codes[2])]);
    expect((await mfa.consumeRecoveryCode(ADMIN.id, codes[1])).ok).toBe(false);
    expect((await mfa.consumeRecoveryCode(ADMIN.id, codes[2])).ok).toBe(false);
  });

  it('yenileme sonrası eski kodların hiçbiri kabul edilmez', async () => {
    const { codes } = await enroll();
    const fresh = await mfa.regenerateRecoveryCodes(ADMIN.id);
    expect(fresh).toHaveLength(10);
    for (const c of codes) expect((await mfa.consumeRecoveryCode(ADMIN.id, c)).ok).toBe(false);
    expect((await mfa.consumeRecoveryCode(ADMIN.id, fresh[0])).ok).toBe(true);
  });

  it('geçersiz biçim istisna fırlatmaz', async () => {
    await enroll();
    expect(await mfa.consumeRecoveryCode(ADMIN.id, '???')).toEqual({ ok: false, reason: 'format' });
    expect(await mfa.consumeRecoveryCode(ADMIN.id, undefined)).toEqual({ ok: false, reason: 'format' });
  });
});

describe('admin:mfa-reset (adminOpsService.resetAdminMfa)', () => {
  it('2FA kaydını siler, bütün web oturumlarını iptal eder, ADMIN_MFA_RESET yazar', async () => {
    await enroll();
    await webSessions.createWebSession(ADMIN.id, { role: 'ADMIN' });
    await webSessions.createWebSession(ADMIN.id, { role: 'ADMIN' });
    const r = await ops.resetAdminMfa(' Admin@Eatlas.test ');
    expect(r).toEqual({ ok: true, mfaDeleted: 1, sessionsRevoked: 2 });
    expect(prisma.__mfas.size).toBe(0);
    expect(prisma.__sessions.size).toBe(0);
    expect(logSecurityEvent).toHaveBeenCalledWith('ADMIN_MFA_RESET', expect.objectContaining({ userId: ADMIN.id }));
  });

  it('ADMIN olmayan ya da bulunmayan e-postada hiçbir şey değişmez', async () => {
    seedUser(prisma, { id: 'r1', email: 'r1@test.com', role: 'RESTAURANT' });
    await webSessions.createWebSession('r1');
    expect(await ops.resetAdminMfa('r1@test.com')).toEqual({ ok: false, code: 'NOT_ADMIN' });
    expect(await ops.resetAdminMfa('yok@test.com')).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(await ops.resetAdminMfa('gecersiz')).toEqual({ ok: false, code: 'INVALID_EMAIL' });
    expect(prisma.__sessions.size).toBe(1);
    expect(logSecurityEvent).not.toHaveBeenCalled();
  });
});

describe('admin:create (adminOpsService.createAdmin)', () => {
  it('ADMIN oluşturur, şifreyi hash\'ler, ADMIN_CREATED yazar (şifre olayda yok)', async () => {
    const r = await ops.createAdmin({ email: 'Yeni@Eatlas.test', displayName: 'Yeni Admin', password: 'cok-gizli-sifre' });
    expect(r.ok).toBe(true);
    const u = [...prisma.__users.values()].find((x) => x.email === 'yeni@eatlas.test');
    expect(u.role).toBe('ADMIN');
    expect(u.passwordHash).not.toBe('cok-gizli-sifre');
    expect(JSON.stringify(logSecurityEvent.mock.calls)).not.toContain('cok-gizli-sifre');
    expect(logSecurityEvent).toHaveBeenCalledWith('ADMIN_CREATED', expect.any(Object));
  });

  it.each([
    [{ email: 'a@b.co', displayName: 'A', password: 'kisa' }, 'INVALID_PASSWORD'],
    [{ email: 'a@b.co', displayName: 'A', password: 'x'.repeat(129) }, 'INVALID_PASSWORD'],
    [{ email: 'gecersiz', displayName: 'A', password: 'yeterince-uzun' }, 'INVALID_EMAIL'],
    [{ email: 'a@b.co', displayName: ' ', password: 'yeterince-uzun' }, 'INVALID_NAME'],
  ])('geçersiz girdi %#', async (input, code) => {
    expect(await ops.createAdmin(input)).toEqual({ ok: false, code });
  });

  it('mevcut e-postada hata, kayıt oluşmaz', async () => {
    const before = prisma.__users.size;
    expect(await ops.createAdmin({ email: ADMIN.email, displayName: 'X', password: 'yeterince-uzun' }))
      .toEqual({ ok: false, code: 'EMAIL_EXISTS' });
    expect(prisma.__users.size).toBe(before);
  });
});

describe('validateMfaEnv', () => {
  const KEY = crypto.randomBytes(32).toString('base64');

  it('üretimde anahtar yoksa hata; mesaj değişken adını söyler', () => {
    const { errors } = validateMfaEnv({ NODE_ENV: 'production' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('MFA_ENCRYPTION_KEY');
  });

  it('üretimde 32 bayta çözülemeyen anahtar hata; değer mesajda yok', () => {
    const bad = 'kisa-ama-gizli-deger';
    const { errors } = validateMfaEnv({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: bad });
    expect(errors).toHaveLength(1);
    expect(errors[0]).not.toContain(bad);
  });

  it('geçerli anahtar → hata/uyarı yok', () => {
    expect(validateMfaEnv({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: KEY })).toEqual({ errors: [], warnings: [] });
  });

  it('geliştirmede yoksa yalnızca uyarı (uygulama açılır)', () => {
    const r = validateMfaEnv({ NODE_ENV: 'development' });
    expect(r.errors).toEqual([]);
    expect(r.warnings[0]).toContain('MFA_ENCRYPTION_KEY');
  });
});

describe('şema', () => {
  const schema = fs.readFileSync(path.join(__dirname, '../../../prisma/schema.prisma'), 'utf8');

  it('AdminMfa hesap silinince cascade silinir (KVKK)', () => {
    const block = schema.match(/^model AdminMfa \{([\s\S]*?)^\}/m)[1];
    expect(block).toMatch(/user\s+User\s+@relation\(fields: \[userId\], references: \[id\], onDelete: Cascade\)/);
    expect(block).toMatch(/userId\s+String\s+@unique/);
  });

  it('User tablosuna 2FA kolonu eklenmedi (yalnızca ilişki alanı)', () => {
    const user = schema.match(/^model User \{([\s\S]*?)^\}/m)[1];
    expect(user).not.toMatch(/^\s+(mfa\w*|totp\w*|\w*Secret\w*)\s+String/m);
    expect(user).toMatch(/adminMfa\s+AdminMfa\?/);
  });
});
