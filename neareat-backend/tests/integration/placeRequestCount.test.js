'use strict';

// Admin yer talepleri listesi: her satırda o mekânı öneren TOPLAM kullanıcı sayısı (requestCount).

jest.mock('../../src/utils/prisma', () => ({
  placeRequest: { findUnique: jest.fn(), create: jest.fn(), findMany: jest.fn(), count: jest.fn(), update: jest.fn() },
  user: { findUnique: jest.fn() },
}));
jest.mock('../../src/services/firebase', () => ({
  getAuth: () => ({ verifyIdToken: jest.fn(), deleteUser: jest.fn() }),
  getMessaging: () => ({ send: jest.fn() }),
}));
jest.mock('../../src/services/redis', () => ({
  getRedis: () => ({ get: jest.fn(), set: jest.fn(), del: jest.fn(), ping: jest.fn().mockResolvedValue('PONG') }),
  cacheGet: jest.fn().mockResolvedValue(undefined),
  cacheSet: jest.fn().mockResolvedValue(undefined),
  cacheDel: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/services/logService', () => ({
  logRequest: jest.fn().mockResolvedValue(undefined),
  logActivity: jest.fn().mockResolvedValue(undefined),
  ACTIVITY_TYPES: {},
}));
jest.mock('../../src/jobs/reservationReminders', () => ({ scheduleReservationReminders: jest.fn() }));
jest.mock('../../src/jobs/smartNotifications', () => ({ scheduleSmartNotifications: jest.fn() }));
jest.mock('../../src/jobs/feedbackAggregator', () => ({ scheduleFeedbackAggregation: jest.fn() }));
jest.mock('../../src/jobs/friendSuggestions', () => ({ scheduleFriendSuggestions: jest.fn(), runFriendSuggestionsJob: jest.fn() }));

const request = require('supertest');
const { createTestToken } = require('../helpers');
const app = require('../../src/app');
const prisma = require('../../src/utils/prisma');

const adminToken = createTestToken({ id: 'admin-1', email: 'a@test.com', role: 'ADMIN' });
const row = (id, placeId, placeName) => ({
  id, placeId, placeName, placeAddress: null, note: null, status: 'PENDING', createdAt: new Date(),
  user: { id: `u-${id}`, displayName: 'K', email: `${id}@test.com` },
});

beforeEach(() => {
  jest.clearAllMocks();
  prisma.user.findUnique.mockResolvedValue({ id: 'admin-1', role: 'ADMIN', isSuspended: false });
});

describe('GET /api/admin/place-requests — requestCount', () => {
  it('her satıra mekânın toplam talep sayısını ekler (sayfadaki mekânlar için tek ek sorgu)', async () => {
    prisma.placeRequest.findMany
      .mockResolvedValueOnce([row('a', 'p1', 'Ege'), row('b', 'p2', 'Köşe'), row('c', 'p1', 'Ege')])
      // sayım sorgusu: p1 → 3 talep (biri bu sayfada olmayan, örn. İncelendi), p2 → 1
      .mockResolvedValueOnce([{ placeId: 'p1' }, { placeId: 'p1' }, { placeId: 'p1' }, { placeId: 'p2' }]);
    prisma.placeRequest.count.mockResolvedValue(3);

    const res = await request(app).get('/api/admin/place-requests?status=PENDING').set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.requests.map((r) => [r.id, r.requestCount])).toEqual([['a', 3], ['b', 1], ['c', 3]]);
    // Sayım durum filtresinden bağımsız: yalnızca sayfadaki mekânlarla sınırlı
    expect(prisma.placeRequest.findMany).toHaveBeenLastCalledWith({
      where: { placeId: { in: ['p1', 'p2'] } },
      select: { placeId: true },
    });
    expect(res.body.total).toBe(3);
  });

  it('boş sayfada sayım sorgusu yapılmaz', async () => {
    prisma.placeRequest.findMany.mockResolvedValueOnce([]);
    prisma.placeRequest.count.mockResolvedValue(0);
    const res = await request(app).get('/api/admin/place-requests').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.requests).toEqual([]);
    expect(prisma.placeRequest.findMany).toHaveBeenCalledTimes(1);
  });
});
