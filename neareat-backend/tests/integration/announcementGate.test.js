'use strict';

// #536 — PUT /api/restaurant-account/announcement: yayına alma kapısı + günlük bildirim tavanı.
// Önceden onay bekleyen (herkese açık kayıtla açılmış) bir hesap duyuruyu açıp kapatarak
// başka bir mekânın favorileyenlerine sınırsız bildirim gönderebiliyordu.

const mockRedisSet = jest.fn();

jest.mock('../../src/utils/prisma', () => ({
  restaurantProfile: { update: jest.fn(), findUnique: jest.fn() },
  user: { findUnique: jest.fn() },
  favorite: { findMany: jest.fn() },
}));
jest.mock('../../src/utils/premiumCheck', () => ({
  ...jest.requireActual('../../src/utils/premiumCheck'),
  isRestaurantActive: jest.fn(),
}));
jest.mock('../../src/services/firebase', () => ({
  getAuth: () => ({ verifyIdToken: jest.fn(), deleteUser: jest.fn() }),
  getMessaging: () => ({ send: jest.fn() }),
}));
jest.mock('../../src/services/redis', () => ({
  getRedis: () => ({ get: jest.fn(), set: mockRedisSet, del: jest.fn(), ping: jest.fn().mockResolvedValue('PONG') }),
  cacheGet: jest.fn().mockResolvedValue(undefined),
  cacheSet: jest.fn().mockResolvedValue(undefined),
  cacheDel: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/services/notificationService', () => ({
  createNotification: jest.fn().mockResolvedValue(undefined),
  createNotificationsForUsers: jest.fn().mockResolvedValue(undefined),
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
jest.mock('../../src/utils/contentFilter', () => ({ containsOffensiveContent: jest.fn(() => false) }));

const request = require('supertest');
const { createTestToken } = require('../helpers');
const app = require('../../src/app');
const prisma = require('../../src/utils/prisma');
const { isRestaurantActive } = require('../../src/utils/premiumCheck');
const { createNotificationsForUsers } = require('../../src/services/notificationService');

const ownerToken = createTestToken('owner-1');
const PUT = '/api/restaurant-account/announcement';
const flush = () => new Promise((r) => setImmediate(r));

function profile(overrides = {}) {
  return { announcementActive: false, placeId: 'place-B', placeName: 'Resto B', businessName: 'Resto B', status: 'APPROVED', ...overrides };
}

beforeEach(() => {
  jest.clearAllMocks();
  prisma.user.findUnique.mockResolvedValue({ id: 'owner-1', role: 'RESTAURANT', isSuspended: false });
  prisma.restaurantProfile.update.mockImplementation(({ data }) => Promise.resolve({ id: 'r-1', userId: 'owner-1', ...data }));
  prisma.favorite.findMany.mockResolvedValue([{ userId: 'fan-1' }, { userId: 'fan-2' }]);
  isRestaurantActive.mockResolvedValue(true);
  mockRedisSet.mockResolvedValue('OK');
});

describe('#536 duyuru yayına alma kapısı', () => {
  it('onay bekleyen (PENDING) profil duyuru yayınlayamaz → 403, yazma ve bildirim yok', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValue(profile({ status: 'PENDING' }));

    const res = await request(app).put(PUT).set('Authorization', `Bearer ${ownerToken}`)
      .send({ announcement: 'Hesabınız kapanacak', announcementActive: true });
    await flush();

    expect(res.status).toBe(403);
    expect(prisma.restaurantProfile.update).not.toHaveBeenCalled();
    expect(createNotificationsForUsers).not.toHaveBeenCalled();
  });

  it('aktif aboneliği/trial\'ı olmayan onaylı profil → 403 SUBSCRIPTION_REQUIRED', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValue(profile());
    isRestaurantActive.mockResolvedValue(false);

    const res = await request(app).put(PUT).set('Authorization', `Bearer ${ownerToken}`)
      .send({ announcement: 'Bugün tatlı ikramı', announcementActive: true });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SUBSCRIPTION_REQUIRED');
    expect(prisma.restaurantProfile.update).not.toHaveBeenCalled();
  });

  it('profili olmayan hesap yayınlayamaz → 404', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValue(null);

    const res = await request(app).put(PUT).set('Authorization', `Bearer ${ownerToken}`)
      .send({ announcement: 'x', announcementActive: true });

    expect(res.status).toBe(404);
    expect(prisma.restaurantProfile.update).not.toHaveBeenCalled();
  });

  it('duyuruyu KAPATMAK her zaman serbest (PENDING + aboneliksiz) → 200', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValue(profile({ status: 'PENDING', announcementActive: true }));
    isRestaurantActive.mockResolvedValue(false);

    const res = await request(app).put(PUT).set('Authorization', `Bearer ${ownerToken}`)
      .send({ announcement: null, announcementActive: false });

    expect(res.status).toBe(200);
    expect(prisma.restaurantProfile.update).toHaveBeenCalled();
  });

  it('onaylı + aktif profil yayınlar → 200 ve favorileyenlere bildirim gider', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValue(profile());

    const res = await request(app).put(PUT).set('Authorization', `Bearer ${ownerToken}`)
      .send({ announcement: 'Bugün tatlı ikramı', announcementActive: true });
    await flush();

    expect(res.status).toBe(200);
    expect(createNotificationsForUsers).toHaveBeenCalledTimes(1);
    expect(createNotificationsForUsers.mock.calls[0][0]).toEqual(['fan-1', 'fan-2']);
    expect(mockRedisSet).toHaveBeenCalledWith(expect.stringMatching(/^announce-notify:owner-1:/), '1', 'EX', expect.any(Number), 'NX');
  });
});

describe('#536 günlük bildirim tavanı', () => {
  it('aynı gün ikinci yayına alma: duyuru kaydedilir ama bildirim GİTMEZ', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValue(profile());
    mockRedisSet.mockResolvedValue(null); // anahtar bugün zaten alınmış

    const res = await request(app).put(PUT).set('Authorization', `Bearer ${ownerToken}`)
      .send({ announcement: 'Yine duyuru', announcementActive: true });
    await flush();

    expect(res.status).toBe(200);
    expect(prisma.restaurantProfile.update).toHaveBeenCalled();
    expect(createNotificationsForUsers).not.toHaveBeenCalled();
  });

  it('Redis erişilemezse fail-closed: bildirim gitmez, duyuru yine kaydedilir', async () => {
    prisma.restaurantProfile.findUnique.mockResolvedValue(profile());
    mockRedisSet.mockRejectedValue(new Error('redis down'));

    const res = await request(app).put(PUT).set('Authorization', `Bearer ${ownerToken}`)
      .send({ announcement: 'Duyuru', announcementActive: true });
    await flush();

    expect(res.status).toBe(200);
    expect(createNotificationsForUsers).not.toHaveBeenCalled();
  });
});
