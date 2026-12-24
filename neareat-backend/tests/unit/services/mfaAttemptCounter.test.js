'use strict';

/**
 * Düzeltme turu O1/küçükler: hesap başı 2FA hakkı — Redis'te sayaç atomik ve her zaman süreli,
 * süreç içi yedek sayaç YALNIZCA Redis hata verince kullanılır.
 *
 * Sahte Redis gerçek komut semantiğine uyar: olmayan anahtarda DECR/INCR anahtarı SÜRESİZ
 * yaratır, TTL olmayan anahtarda -2, süresizde -1 döner, süre dolunca anahtar kaybolur.
 * Uygulamanın Lua betikleri bu komutlarla aynı adımlar izlenerek taklit edilir; betiklerin
 * kendisi `tests/integration/mfaAttemptCounter.redis.test.js` ile gerçek Redis'te sınanır.
 */

const mockStore = new Map(); // key → { value: string, expiresAt: number|null }
let mockRedisDown = false;
let mockNow = 1_000_000;

function live(k) {
  const e = mockStore.get(k);
  if (e && e.expiresAt !== null && e.expiresAt <= mockNow) { mockStore.delete(k); return null; }
  return e || null;
}
const cmd = {
  get: (k) => live(k)?.value ?? null,
  set: (k, v, ttl) => { mockStore.set(k, { value: String(v), expiresAt: ttl ? mockNow + ttl * 1000 : null }); },
  del: (k) => { mockStore.delete(k); },
  ttl: (k) => { const e = live(k); if (!e) return -2; return e.expiresAt === null ? -1 : Math.ceil((e.expiresAt - mockNow) / 1000); },
  expire: (k, ttl) => { const e = live(k); if (e) e.expiresAt = mockNow + ttl * 1000; },
  incrBy: (k, d) => { const e = live(k); if (!e) { mockStore.set(k, { value: String(d), expiresAt: null }); return d; } e.value = String(Number(e.value) + d); return Number(e.value); },
};

// Uygulamadaki betiklerin adım adım karşılığı (betik metnindeki komuta göre seçilir).
function fakeEval(script, _n, k, ttlArg) {
  const ttl = Number(ttlArg);
  const raw = cmd.get(k);
  const n = raw === null ? null : Number.isFinite(Number(raw)) ? Number(raw) : null;
  if (script.includes("'INCR'")) {
    if (n === null || n < 0) cmd.set(k, 0, ttl);
    else if (cmd.ttl(k) < 0) cmd.expire(k, ttl);
    return cmd.incrBy(k, 1);
  }
  if (script.includes("'DECR'")) {
    if (n === null) return 0;
    if (n <= 1) { cmd.del(k); return 0; }
    if (cmd.ttl(k) < 0) cmd.expire(k, ttl);
    return cmd.incrBy(k, -1);
  }
  if (raw === null) return 0;
  if (n === null || n < 0) { cmd.del(k); return 0; }
  if (cmd.ttl(k) < 0) cmd.expire(k, ttl);
  return n;
}

const down = () => { if (mockRedisDown) throw new Error('ECONNREFUSED'); };
const mockRedis = {
  eval: jest.fn(async (...args) => { down(); return fakeEval(...args); }),
  get: jest.fn(async (k) => { down(); return cmd.get(k); }),
  decr: jest.fn(async (k) => { down(); return cmd.incrBy(k, -1); }),
  incr: jest.fn(async (k) => { down(); return cmd.incrBy(k, 1); }),
};

jest.mock('../../../src/services/redis', () => ({
  getRedis: () => mockRedis,
  cacheGet: jest.fn(),
  cacheSet: jest.fn(),
  cacheDel: jest.fn(async (k) => { down(); cmd.del(k); }),
}));

const la = require('../../../src/services/loginAttempts');

beforeEach(() => { mockStore.clear(); mockRedisDown = false; mockNow = 1_000_000; la.__resetMemoryMfaFails(); jest.clearAllMocks(); });

it('Redis sağlıklı: sayaç süreyle birlikte yazılır (SET NX EX 900 + INCR), 11. hak reddedilir', async () => {
  for (let i = 1; i <= 10; i += 1) expect(await la.claimMfaAttempt('u1')).toEqual({ count: i, allowed: true });
  expect(await la.claimMfaAttempt('u1')).toEqual({ count: 11, allowed: false });
  expect(cmd.ttl('mfa-fail:u1')).toBe(900);
  expect(await la.isMfaLocked('u1')).toBe(true);
});

it('Redis sağlıklıyken bellek sayacı kullanılmaz (temizlik bütün replikalarda geçerli)', async () => {
  for (let i = 0; i < 9; i += 1) await la.claimMfaAttempt('u2');
  await la.clearMfaFailures('u2');
  expect(await la.isMfaLocked('u2')).toBe(false);
  expect(await la.claimMfaAttempt('u2')).toEqual({ count: 1, allowed: true });
});

it('geri verme (refund) sayacı bir azaltır', async () => {
  await la.claimMfaAttempt('u3');
  await la.claimMfaAttempt('u3');
  await la.refundMfaAttempt('u3');
  expect(cmd.get('mfa-fail:u3')).toBe('1');
  expect(cmd.ttl('mfa-fail:u3')).toBe(900); // iade süreyi korur
});

it('iade, sayaç silindikten sonra: anahtar yaratılmaz, sonraki hak süreli başlar', async () => {
  await la.claimMfaAttempt('u5');
  await la.clearMfaFailures('u5');
  await la.refundMfaAttempt('u5');
  expect(cmd.ttl('mfa-fail:u5')).toBe(-2);
  expect(await la.claimMfaAttempt('u5')).toEqual({ count: 1, allowed: true });
  expect(cmd.ttl('mfa-fail:u5')).toBe(900);
});

it('iade, pencerenin süresi dolduktan sonra: anahtar yaratılmaz', async () => {
  await la.claimMfaAttempt('u6');
  mockNow += 901 * 1000;
  await la.refundMfaAttempt('u6');
  expect(cmd.ttl('mfa-fail:u6')).toBe(-2);
});

it('süresiz kalmış eski anahtar kendiliğinden iyileşir: kilit en geç bir pencere sonra kalkar', async () => {
  cmd.set('mfa-fail:u7', 12); // önceki sürümden: süresiz, eşik üstü
  expect(await la.isMfaLocked('u7')).toBe(true);
  expect(cmd.ttl('mfa-fail:u7')).toBe(900);
  mockNow += 901 * 1000;
  expect(await la.isMfaLocked('u7')).toBe(false);

  cmd.set('mfa-fail:u8', -1); // süresiz negatif
  expect(await la.claimMfaAttempt('u8')).toEqual({ count: 1, allowed: true });
  expect(cmd.ttl('mfa-fail:u8')).toBe(900);
});

it('bellek yedeğinde iade kayıt yaratmaz', async () => {
  mockRedisDown = true;
  await la.refundMfaAttempt('u9');
  expect(await la.claimMfaAttempt('u9')).toEqual({ count: 1, allowed: true });
});

it('Redis kapalıyken süreç içi yedek sayaç devreye girer (fail-closed eğilimli)', async () => {
  mockRedisDown = true;
  for (let i = 0; i < 10; i += 1) await la.claimMfaAttempt('u4');
  expect((await la.claimMfaAttempt('u4')).allowed).toBe(false);
  expect(await la.isMfaLocked('u4')).toBe(true);
});
