'use strict';

/**
 * Web paneli testleri (#524/#525/#526) için ortak yardımcılar.
 *
 * `createFakePrisma`: `user` ve `webSession` için BELLEKTE durum tutan sahte Prisma —
 * oturum akışı çok adımlıdır (giriş → çerez → oturum → çıkış) ve adımların birbirine
 * bağlanabilmesi için satırların gerçekten saklanması gerekir. Diğer modeller için her
 * metodu `null` dönen otomatik `jest.fn()` üretilir; testler gerektiğinde üzerine yazar.
 */

const bcrypt = require('bcryptjs');

function sameValue(a, b) {
  if (a instanceof Date || b instanceof Date) {
    return a != null && b != null && new Date(a).getTime() === new Date(b).getTime();
  }
  return a === b;
}

// Prisma `where` alt kümesi: eşitlik, `null`, `{ not }`, `{ lt }`, `{ has }`, `OR`, `NOT`.
function matches(row, where = {}) {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return v.some((w) => matches(row, w));
    if (k === 'AND') return v.every((w) => matches(row, w));
    if (k === 'NOT') return !matches(row, v);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v) return !sameValue(row[k] ?? null, v.not);
      if ('lt' in v) return row[k] !== null && row[k] !== undefined && row[k] < v.lt;
      if ('gt' in v) return row[k] !== null && row[k] !== undefined && row[k] > v.gt;
      if ('has' in v) return Array.isArray(row[k]) && row[k].includes(v.has);
      return false;
    }
    if (v === null) return row[k] === null || row[k] === undefined;
    return sameValue(row[k], v);
  });
}

// Prisma `data` alt kümesi: düz değer ve `{ increment }`.
function applyData(row, data) {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) && 'increment' in v) {
      row[k] = (row[k] || 0) + v.increment;
    } else if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) && 'decrement' in v) {
      row[k] = (row[k] || 0) - v.decrement;
    } else {
      row[k] = v;
    }
  }
  return row;
}

function pick(row, select) {
  if (!select) return { ...row };
  const out = {};
  for (const k of Object.keys(select)) if (select[k]) out[k] = row[k];
  return out;
}

function createFakePrisma() {
  const users = new Map();
  const sessions = new Map();
  const mfas = new Map(); // userId → AdminMfa satırı

  const user = {
    findUnique: jest.fn(async ({ where }) => {
      for (const u of users.values()) if (matches(u, where)) return { ...u };
      return null;
    }),
    findFirst: jest.fn(async ({ where } = {}) => {
      for (const u of users.values()) if (matches(u, where)) return { ...u };
      return null;
    }),
    update: jest.fn(async ({ where, data }) => {
      const u = users.get(where.id);
      if (!u) throw new Error('user not found');
      Object.assign(u, data);
      return { ...u };
    }),
    create: jest.fn(async ({ data }) => {
      const u = { id: `u-${users.size + 1}`, ...data };
      users.set(u.id, u);
      return { ...u };
    }),
    delete: jest.fn(async ({ where }) => {
      const u = users.get(where.id);
      users.delete(where.id);
      return u;
    }),
    count: jest.fn(async () => users.size),
  };

  const webSession = {
    findUnique: jest.fn(async ({ where, include }) => {
      const s = sessions.get(where.id);
      if (!s) return null;
      const out = { ...s };
      if (include?.user) out.user = users.has(s.userId) ? { ...users.get(s.userId) } : null;
      return out;
    }),
    create: jest.fn(async ({ data }) => {
      const s = { mfaVerifiedAt: null, revokedAt: null, mfaFailedAttempts: 0, role: null, createdAt: new Date(Date.now()), ...data };
      sessions.set(s.id, s);
      return { ...s };
    }),
    update: jest.fn(async ({ where, data, select }) => {
      const s = sessions.get(where.id);
      if (!s) throw new Error('session not found');
      applyData(s, data);
      return pick(s, select);
    }),
    updateMany: jest.fn(async ({ where, data }) => {
      let count = 0;
      for (const s of sessions.values()) if (matches(s, where)) { applyData(s, data); count += 1; }
      return { count };
    }),
    deleteMany: jest.fn(async ({ where }) => {
      let count = 0;
      for (const [id, s] of sessions) {
        if (matches(s, where)) { sessions.delete(id); count += 1; }
      }
      return { count };
    }),
  };

  // AdminMfa (#546): satırlar gerçekten saklanır; updateMany koşullu yazmayı (iyimser kilit,
  // tekrar koruması) gerçek DB gibi uygular.
  const adminMfa = {
    findUnique: jest.fn(async ({ where, select }) => {
      const row = mfas.get(where.userId);
      return row ? pick(row, select) : null;
    }),
    create: jest.fn(async ({ data }) => {
      if (mfas.has(data.userId)) throw Object.assign(new Error('Unique constraint'), { code: 'P2002' });
      const row = {
        id: `mfa-${mfas.size + 1}`, secretEnc: null, pendingSecretEnc: null, enrollPurpose: null,
        enabledAt: null, lastUsedStep: null, recoveryCodeHashes: [], emailCodeHash: null,
        emailCodeExpiresAt: null, emailCodeAttempts: 0, version: 0,
        createdAt: new Date(Date.now()), updatedAt: new Date(Date.now()), ...data,
      };
      mfas.set(row.userId, row);
      return { ...row };
    }),
    upsert: jest.fn(async ({ where, create, update }) => {
      const row = mfas.get(where.userId);
      if (row) { applyData(row, update); return { ...row }; }
      return adminMfa.create({ data: create });
    }),
    updateMany: jest.fn(async ({ where, data }) => {
      let count = 0;
      for (const row of mfas.values()) {
        if (matches(row, where)) { applyData(row, data); row.updatedAt = new Date(Date.now()); count += 1; }
      }
      return { count };
    }),
    deleteMany: jest.fn(async ({ where }) => {
      let count = 0;
      for (const [k, row] of mfas) if (matches(row, where)) { mfas.delete(k); count += 1; }
      return { count };
    }),
  };

  const base = {
    user,
    webSession,
    adminMfa,
    $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    __users: users,
    __sessions: sessions,
    __mfas: mfas,
  };
  base.$transaction = jest.fn((arg) => (typeof arg === 'function' ? arg(proxy) : Promise.all(arg)));

  const autoModels = {};
  const proxy = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== 'string' || prop === 'then' || prop.startsWith('__')) return undefined;
      if (!autoModels[prop]) {
        autoModels[prop] = new Proxy({}, {
          get(m, fn) {
            if (!m[fn]) m[fn] = jest.fn().mockResolvedValue(null);
            return m[fn];
          },
        });
      }
      return autoModels[prop];
    },
  });
  return proxy;
}

const VALID_PW = 'dogru-sifre-123';
const VALID_PW_HASH = bcrypt.hashSync(VALID_PW, 4);

/** Sahte DB'ye kullanıcı ekler. */
function seedUser(prisma, overrides = {}) {
  const id = overrides.id || `user-${prisma.__users.size + 1}`;
  const u = {
    id,
    email: `${id}@test.com`,
    displayName: 'Test',
    photoUrl: null,
    googleId: null,
    fcmToken: null,
    passwordHash: VALID_PW_HASH,
    authProvider: 'email',
    role: 'RESTAURANT',
    isSuspended: false,
    emailVerified: true,
    starCount: 0,
    bio: null,
    city: null,
    favoriteCuisines: [],
    isPublic: true,
    shareWithFriendsRecommender: false,
    emailVerificationToken: null,
    emailVerificationExpiry: null,
    passwordResetToken: null,
    passwordResetExpiry: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
  prisma.__users.set(id, u);
  return u;
}

/** `Set-Cookie` yanıtından oturum çerezinin ham değerini çıkarır. */
function extractSid(res) {
  const header = [].concat(res.headers['set-cookie'] || []).find((c) => c.startsWith('__Host-eatlas_sid='));
  if (!header) return null;
  return decodeURIComponent(header.split(';')[0].split('=').slice(1).join('='));
}

/** Her test/istek grubuna ayrı IP — authLimiter (20/15dk) bütçesi testler arasında taşmasın. */
let ipCounter = 0;
function nextIp() {
  ipCounter += 1;
  return `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

module.exports = { createFakePrisma, seedUser, extractSid, nextIp, VALID_PW };
