'use strict';

/**
 * E-posta gönderim sınırı (O2): sıkı sürüm (admin 2FA kodu) Redis yokken de sınırlar ve
 * atomik sayar; gevşek sürüm (doğrulama / şifre sıfırlama) değişmeden fail-open kalır.
 */

const mockStore = new Map(); // key → { value: number, ttl: number|null }
let mockRedisDown = false;

function mockFakeMulti() {
  const ops = [];
  const chain = {
    set: (k, v, ex, ttl, nx) => { ops.push(['set', k, v, ttl, nx]); return chain; },
    incr: (k) => { ops.push(['incr', k]); return chain; },
    exec: async () => {
      if (mockRedisDown) throw new Error('ECONNREFUSED');
      // MULTI atomik: bütün komutlar araya başka komut girmeden sırayla çalışır.
      return ops.map(([op, k, v, ttl, nx]) => {
        if (op === 'set') {
          if (nx === 'NX' && mockStore.has(k)) return [null, null];
          mockStore.set(k, { value: Number(v), ttl });
          return [null, 'OK'];
        }
        const e = mockStore.get(k) || { value: 0, ttl: null }; // gerçek INCR: yoksa süresiz yaratır
        e.value += 1;
        mockStore.set(k, e);
        return [null, e.value];
      });
    },
  };
  return chain;
}

jest.mock('../../../src/services/redis', () => ({
  getRedis: () => ({ multi: mockFakeMulti }),
  cacheGet: jest.fn(async (k) => {
    if (mockRedisDown) return null; // gerçek cacheGet hatayı yutar
    return mockStore.has(k) ? mockStore.get(k).value : null;
  }),
  cacheSet: jest.fn(async (k, v, ttl) => { if (!mockRedisDown) mockStore.set(k, { value: v, ttl }); }),
}));

const t = require('../../../src/services/emailThrottle');

beforeEach(() => { mockStore.clear(); mockRedisDown = false; t.__resetMemoryEmailSends(); });

describe('isEmailSendThrottledStrict', () => {
  it('Redis sağlıklı: saatte 3 gönderim, 4. reddedilir; sayaç süreli', async () => {
    for (let i = 0; i < 3; i += 1) expect(await t.isEmailSendThrottledStrict('adminmfa', 'A@x.com')).toBe(false);
    expect(await t.isEmailSendThrottledStrict('adminmfa', 'a@x.com')).toBe(true);
    expect(mockStore.get('email-throttle:adminmfa:a@x.com').ttl).toBe(3600);
  });

  it('paralel istekler tavanı aşamaz', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => t.isEmailSendThrottledStrict('adminmfa', 'p@x.com')));
    expect(results.filter((throttled) => !throttled)).toHaveLength(3);
  });

  it('Redis kapalı: bellek yedeğiyle yine saatte 3 gönderim (fail-closed)', async () => {
    mockRedisDown = true;
    for (let i = 0; i < 3; i += 1) expect(await t.isEmailSendThrottledStrict('adminmfa', 'd@x.com')).toBe(false);
    expect(await t.isEmailSendThrottledStrict('adminmfa', 'd@x.com')).toBe(true);
    expect(await t.isEmailSendThrottledStrict('adminmfa', 'other@x.com')).toBe(false); // adres başına
  });

  it('eski sürümün yazdığı sayaç (cacheSet) kaldığı yerden sayılır', async () => {
    mockStore.set('email-throttle:adminmfa:o@x.com', { value: 3, ttl: 3600 });
    expect(await t.isEmailSendThrottledStrict('adminmfa', 'o@x.com')).toBe(true);
  });
});

describe('isEmailSendThrottled (değişmedi)', () => {
  it('Redis kapalıyken fail-open', async () => {
    mockRedisDown = true;
    for (let i = 0; i < 10; i += 1) expect(await t.isEmailSendThrottled('verify', 'v@x.com')).toBe(false);
  });

  it('Redis sağlıklıyken saatte 3', async () => {
    for (let i = 0; i < 3; i += 1) expect(await t.isEmailSendThrottled('pwreset', 'r@x.com')).toBe(false);
    expect(await t.isEmailSendThrottled('pwreset', 'r@x.com')).toBe(true);
  });
});
