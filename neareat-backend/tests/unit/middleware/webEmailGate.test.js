'use strict';

const fs = require('fs');
const path = require('path');
const { requiresVerifiedEmail } = require('../../../src/middleware/webSession');

const R_UNVERIFIED = { role: 'RESTAURANT', emailVerified: false };
const req = (method, originalUrl) => ({ method, originalUrl });

describe('requiresVerifiedEmail (saf)', () => {
  it.each([
    ['GET', '/api/auth/web/session'],
    ['HEAD', '/api/auth/web/session'],
    ['POST', '/api/auth/web/logout'],
    ['POST', '/api/auth/web/logout-all'],
    ['POST', '/api/auth/verify-email'],
    ['POST', '/api/auth/resend-verification'],
    ['POST', '/api/auth/resend-verification?x=1'],
  ])('muaf: %s %s', (m, u) => {
    expect(requiresVerifiedEmail(R_UNVERIFIED, req(m, u))).toBe(false);
  });

  it.each([
    ['GET', '/api/restaurant-account/me'],
    ['GET', '/api/auth/me'],
    ['PUT', '/api/reservations/1/status'],
    ['POST', '/api/auth/web/session'],
    ['GET', '/api/auth/web/session-x'],
  ])('kapılı: %s %s', (m, u) => {
    expect(requiresVerifiedEmail(R_UNVERIFIED, req(m, u))).toBe(true);
  });

  it('doğrulanmış restoran ve RESTAURANT dışı roller kapıya girmez', () => {
    expect(requiresVerifiedEmail({ role: 'RESTAURANT', emailVerified: true }, req('GET', '/api/x'))).toBe(false);
    expect(requiresVerifiedEmail({ role: 'USER', emailVerified: false }, req('GET', '/api/x'))).toBe(false);
  });
});

describe('restoran abonelik mesajları', () => {
  it('kullanıcıya giden metinlerde "Premium üyelik" kalmadı (mobil code\'a bakıyor)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../src/services/restaurantAccountService.js'), 'utf8');
    expect(src).not.toMatch(/Premium üyelik/);
    expect(src).toMatch(/aktif abonelik gerektirir/);
  });
});
