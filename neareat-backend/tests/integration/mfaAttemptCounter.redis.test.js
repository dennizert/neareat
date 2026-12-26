'use strict';

/**
 * Hesap başı 2FA sayacı — GERÇEK Redis ile (O1). `TEST_REDIS_URL` verilmezse atlanır
 * (CI'da Redis yok). Yerelde: `TEST_REDIS_URL=redis://127.0.0.1:6379 npx jest mfaAttemptCounter.redis`
 *
 * Doğrulanan: iade olmayan/süresi dolmuş anahtarı yeniden yaratmaz, sayaç negatife inmez,
 * anahtar hiçbir zaman süresiz kalmaz; önceki sürümden kalmış süresiz/negatif anahtar ilk
 * dokunuşta pencereye bağlanır.
 */

const REDIS_URL = process.env.TEST_REDIS_URL;
const describeRedis = REDIS_URL ? describe : describe.skip;

describeRedis('2FA sayacı (gerçek Redis)', () => {
  let la;
  let redis;
  const prefix = `t${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  let n = 0;
  const uid = () => `${prefix}-${(n += 1)}`;
  const key = (u) => `mfa-fail:${u}`;

  beforeAll(async () => {
    process.env.REDIS_URL = REDIS_URL;
    process.env.MFA_FAIL_WINDOW_SECONDS = '900';
    jest.resetModules();
    la = require('../../src/services/loginAttempts');
    redis = require('../../src/services/redis').getRedis();
    await redis.connect().catch(() => {});
    await redis.ping();
  });

  beforeEach(() => la.__resetMemoryMfaFails());

  afterAll(async () => {
    const keys = await redis.keys(`mfa-fail:${prefix}-*`);
    if (keys.length) await redis.del(...keys);
    await redis.quit();
  });

  it('normal akış: süreli sayaç, iade bir azaltır ve süreyi korur', async () => {
    const u = uid();
    await la.claimMfaAttempt(u);
    await la.claimMfaAttempt(u);
    await la.refundMfaAttempt(u);
    expect(await redis.get(key(u))).toBe('1');
    const ttl = await redis.ttl(key(u));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(900);
    await la.refundMfaAttempt(u);
    expect(await redis.exists(key(u))).toBe(0); // 0'a inen sayaç silinir
  });

  it('iade, sayaç silindikten sonra: anahtar yaratılmaz (süresiz -1 kalmaz)', async () => {
    const u = uid();
    await la.claimMfaAttempt(u);
    await la.clearMfaFailures(u);
    await la.refundMfaAttempt(u);
    expect(await redis.exists(key(u))).toBe(0);
    expect(await la.claimMfaAttempt(u)).toEqual({ count: 1, allowed: true });
    expect(await redis.ttl(key(u))).toBeGreaterThan(0);
  });

  it('iade, pencerenin süresi dolduktan sonra: anahtar yaratılmaz', async () => {
    const u = uid();
    await la.claimMfaAttempt(u);
    await redis.pexpire(key(u), 1);
    await new Promise((r) => setTimeout(r, 20));
    await la.refundMfaAttempt(u);
    expect(await redis.exists(key(u))).toBe(0);
  });

  it('önceki sürümden kalmış süresiz anahtar: kilit okunurken pencereye bağlanır', async () => {
    const u = uid();
    await redis.set(key(u), '12'); // süresiz, eşik üstü
    expect(await la.isMfaLocked(u)).toBe(true);
    const ttl = await redis.ttl(key(u));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(900);
  });

  it('önceki sürümden kalmış süresiz negatif anahtar: harcamada sıfırlanır ve süre alır', async () => {
    const u = uid();
    await redis.set(key(u), '-1');
    expect(await la.claimMfaAttempt(u)).toEqual({ count: 1, allowed: true });
    expect(await redis.ttl(key(u))).toBeGreaterThan(0);

    const v = uid();
    await redis.set(key(v), '3'); // süresiz pozitif: sayı korunur, süre verilir
    expect(await la.claimMfaAttempt(v)).toEqual({ count: 4, allowed: true });
    expect(await redis.ttl(key(v))).toBeGreaterThan(0);
  });

  it('eşzamanlı harcama/silme/iade sonrası anahtar ya yok ya süreli; değer negatif değil', async () => {
    for (let round = 0; round < 30; round += 1) {
      const u = uid();
      await la.claimMfaAttempt(u);
      await Promise.all([la.clearMfaFailures(u), la.refundMfaAttempt(u), la.claimMfaAttempt(u), la.refundMfaAttempt(u)]);
      const exists = await redis.exists(key(u));
      if (exists) {
        expect(await redis.ttl(key(u))).toBeGreaterThan(0);
        expect(Number(await redis.get(key(u)))).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
