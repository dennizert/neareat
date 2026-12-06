'use strict';

/**
 * Düzeltme turu O1/küçükler: hesap başı 2FA hakkı — Redis'te `SET NX EX` + `INCR` tek MULTI'de
 * (sayaç süresiz kalmaz), süreç içi yedek sayaç YALNIZCA Redis hata verince kullanılır.
 */

const mockStore = new Map();
let mockRedisDown = false;

function fakeMulti() {
  const ops = [];
  const chain = {
    set: (k, v, ex, ttl, nx) => { ops.push(['set', k, v, ex, ttl, nx]); return chain; },
    incr: (k) => { ops.push(['incr', k]); return chain; },
    exec: async () => {
      if (mockRedisDown) throw new Error('ECONNREFUSED');
      return ops.map(([op, k, v, , ttl, nx]) => {
        if (op === 'set') {
          if (nx === 'NX' && mockStore.has(k)) return [null, null];
          mockStore.set(k, { value: Number(v), ttl });
          return [null, 'OK'];
        }
        const e = mockStore.get(k) || { value: 0, ttl: null };
        e.value += 1;
        mockStore.set(k, e);
        return [null, e.value];
      });
    },
  };
  return chain;
}

const mockRedis = {
  multi: jest.fn(fakeMulti),
  get: jest.fn(async (k) => { if (mockRedisDown) throw new Error('down'); return mockStore.has(k) ? String(mockStore.get(k).value) : null; }),
  decr: jest.fn(async (k) => { if (mockRedisDown) throw new Error('down'); mockStore.get(k).value -= 1; }),
};

jest.mock('../../../src/services/redis', () => ({
  getRedis: () => mockRedis,
  cacheGet: jest.fn(),
  cacheSet: jest.fn(),
  cacheDel: jest.fn(async (k) => { mockStore.delete(k); }),
}));

const la = require('../../../src/services/loginAttempts');

beforeEach(() => { mockStore.clear(); mockRedisDown = false; la.__resetMemoryMfaFails(); jest.clearAllMocks(); });

it('Redis sağlıklı: sayaç süreyle birlikte yazılır (SET NX EX 900 + INCR), 11. hak reddedilir', async () => {
  for (let i = 1; i <= 10; i += 1) expect(await la.claimMfaAttempt('u1')).toEqual({ count: i, allowed: true });
  expect(await la.claimMfaAttempt('u1')).toEqual({ count: 11, allowed: false });
  expect(mockStore.get('mfa-fail:u1').ttl).toBe(900);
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
  expect(mockStore.get('mfa-fail:u3').value).toBe(1);
});

it('Redis kapalıyken süreç içi yedek sayaç devreye girer (fail-closed eğilimli)', async () => {
  mockRedisDown = true;
  for (let i = 0; i < 10; i += 1) await la.claimMfaAttempt('u4');
  expect((await la.claimMfaAttempt('u4')).allowed).toBe(false);
  expect(await la.isMfaLocked('u4')).toBe(true);
});
