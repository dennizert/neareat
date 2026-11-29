'use strict';

jest.mock('../../../src/services/redis', () => ({
  cacheGet: jest.fn(),
  cacheSet: jest.fn(),
  cacheDel: jest.fn(),
}));

const redis = require('../../../src/services/redis');
const attempts = require('../../../src/services/loginAttempts');

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.LOGIN_FAIL_MAX;
  delete process.env.LOGIN_FAIL_LOCK_SECONDS;
});

describe('loginAttempts', () => {
  it('varsayılan eşik 10, TTL 15 dk; env ile ayarlanır', () => {
    expect(attempts.getLoginFailConfig()).toEqual({ maxFails: 10, lockSeconds: 900 });
    process.env.LOGIN_FAIL_MAX = '3';
    process.env.LOGIN_FAIL_LOCK_SECONDS = 'abc';
    expect(attempts.getLoginFailConfig()).toEqual({ maxFails: 3, lockSeconds: 900 });
  });

  it('anahtar e-posta bazlı, büyük/küçük harf ve boşluk duyarsız', () => {
    expect(attempts.failKey('  Ali@Test.com ')).toBe('login-fail:ali@test.com');
  });

  it('eşikte kilitli, altında değil', async () => {
    redis.cacheGet.mockResolvedValueOnce(9);
    expect(await attempts.isLoginLocked('a@test.com')).toBe(false);
    redis.cacheGet.mockResolvedValueOnce(10);
    expect(await attempts.isLoginLocked('a@test.com')).toBe(true);
  });

  it('başarısızlık sayacı artırılır ve TTL ile yazılır', async () => {
    redis.cacheGet.mockResolvedValueOnce(4);
    expect(await attempts.registerLoginFailure('a@test.com')).toBe(5);
    expect(redis.cacheSet).toHaveBeenCalledWith('login-fail:a@test.com', 5, 900);
  });

  it('Redis yok (null) → hiç kilitlenmez (mevcut davranış)', async () => {
    redis.cacheGet.mockResolvedValue(null);
    expect(await attempts.isLoginLocked('a@test.com')).toBe(false);
  });

  it('önbellek katmanı hata fırlatsa bile giriş akışı bozulmaz (fail-open)', async () => {
    redis.cacheGet.mockRejectedValue(new Error('down'));
    redis.cacheDel.mockImplementation(() => { throw new Error('down'); });
    await expect(attempts.isLoginLocked('a@test.com')).resolves.toBe(false);
    await expect(attempts.registerLoginFailure('a@test.com')).resolves.toBe(0);
    await expect(attempts.clearLoginFailures('a@test.com')).resolves.toBeUndefined();
  });
});
