'use strict';

/**
 * Panel alan adının kökü (`/`) panele yönlenir; API/Railway host'unun kökü 404 kalır.
 * PUBLIC_WEB_ORIGIN = https://panel.eatlastr.com senaryosu.
 */

const request = require('supertest');

jest.mock('../../src/utils/prisma', () => require('../webTestUtils').createFakePrisma());
jest.mock('../../src/services/firebase', () => ({
  getAuth: () => ({ getUserByEmail: jest.fn(), deleteUser: jest.fn() }),
  getMessaging: () => ({ send: jest.fn() }),
}));
jest.mock('../../src/services/redis', () => ({
  getRedis: () => ({ get: jest.fn(), set: jest.fn(), del: jest.fn(), ping: jest.fn().mockResolvedValue('PONG') }),
  cacheGet: jest.fn().mockResolvedValue(null),
  cacheSet: jest.fn().mockResolvedValue(undefined),
  cacheDel: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/jobs/reservationReminders', () => ({ scheduleReservationReminders: jest.fn() }));
jest.mock('../../src/jobs/smartNotifications', () => ({ scheduleSmartNotifications: jest.fn() }));
jest.mock('../../src/jobs/feedbackAggregator', () => ({ scheduleFeedbackAggregation: jest.fn() }));
jest.mock('../../src/jobs/friendSuggestions', () => ({ scheduleFriendSuggestions: jest.fn(), runFriendSuggestionsJob: jest.fn() }));

const ORIGINAL = process.env.PUBLIC_WEB_ORIGIN;
let app;

beforeAll(() => {
  process.env.PUBLIC_WEB_ORIGIN = 'https://panel.eatlastr.com';
  app = require('../../src/app');
});
afterAll(() => {
  if (ORIGINAL === undefined) delete process.env.PUBLIC_WEB_ORIGIN;
  else process.env.PUBLIC_WEB_ORIGIN = ORIGINAL;
});

describe('GET / — panel alan adı kökü', () => {
  it('panel host → 302 /panel/', async () => {
    const res = await request(app).get('/').set('Host', 'panel.eatlastr.com');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/panel/');
  });

  it('API / Railway host → yönlendirme yok (404, eski davranış)', async () => {
    const res = await request(app).get('/').set('Host', 'railway-up-production-6cdc.up.railway.app');
    expect(res.status).toBe(404);
  });

  it('PUBLIC_WEB_ORIGIN yoksa hiçbir host yönlenmez', async () => {
    const saved = process.env.PUBLIC_WEB_ORIGIN;
    delete process.env.PUBLIC_WEB_ORIGIN;
    try {
      const res = await request(app).get('/').set('Host', 'panel.eatlastr.com');
      expect(res.status).toBe(404);
    } finally {
      process.env.PUBLIC_WEB_ORIGIN = saved;
    }
  });

  it('kök dışındaki yollar etkilenmez (/health panel host\'ta da çalışır)', async () => {
    const res = await request(app).get('/health').set('Host', 'panel.eatlastr.com');
    expect(res.status).not.toBe(302);
  });
});
