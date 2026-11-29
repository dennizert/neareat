'use strict';

jest.mock('../../../src/utils/prisma', () => ({ webSession: { deleteMany: jest.fn() } }));
jest.mock('../../../src/services/cronLock', () => ({ withCronLock: jest.fn((_n, fn) => fn()) }));
jest.mock('node-cron', () => ({ schedule: jest.fn() }));

const prisma = require('../../../src/utils/prisma');
const cron = require('node-cron');
const { withCronLock } = require('../../../src/services/cronLock');
const { runWebSessionCleanup, scheduleWebSessionCleanup } = require('../../../src/jobs/webSessionCleanup');

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('webSessionCleanup', () => {
  it('boşta/mutlak süresi geçmiş ve iptal edilmiş satırları siler', async () => {
    prisma.webSession.deleteMany.mockResolvedValue({ count: 7 });
    const now = new Date('2026-11-29T00:00:00Z');
    expect(await runWebSessionCleanup(now)).toBe(7);
    expect(prisma.webSession.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { absoluteExpiresAt: { lt: now } },
          { idleExpiresAt: { lt: now } },
          { revokedAt: { not: null } },
        ],
      },
    });
  });

  it('DB hatasında 0 döner, fırlatmaz', async () => {
    prisma.webSession.deleteMany.mockRejectedValue(new Error('db'));
    await expect(runWebSessionCleanup()).resolves.toBe(0);
  });

  it('günlük, İstanbul saatiyle ve withCronLock ile planlanır', async () => {
    scheduleWebSessionCleanup();
    const [expr, fn, opts] = cron.schedule.mock.calls[0];
    expect(expr).toBe('30 3 * * *');
    expect(opts).toEqual({ timezone: 'Europe/Istanbul' });
    prisma.webSession.deleteMany.mockResolvedValue({ count: 0 });
    await fn();
    expect(withCronLock).toHaveBeenCalledWith('webSessionCleanup', runWebSessionCleanup);
  });
});
