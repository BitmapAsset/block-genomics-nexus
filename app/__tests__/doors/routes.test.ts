/**
 * Route-level integration tests for `/api/v1/blocks/[height]/doors/*`.
 *
 * Mocks `next/server`, `@/lib/prisma`, `@/lib/bip322-verify`,
 * `@/lib/ownership-gate`, and `@/lib/api-rate-limit` in the same style as
 * `__tests__/security/deed-ord-down.test.ts`. Uses obviously fake addresses,
 * IDs, and signatures only.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const mockVerifyBip322Signature = jest.fn();
const mockRequireLiveBlockOwner = jest.fn();
const mockRequireVerifiedBlock = jest.fn();
const mockEnforceRateLimit = jest.fn();

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number; headers?: Record<string, string> }) => ({
      body,
      status: init?.status ?? 200,
      headers: new Map(Object.entries(init?.headers ?? {})),
      json: async () => body,
    }),
  },
  NextRequest: class {},
}));

jest.mock('@/lib/prisma', () => {
  const state = {
    doors: [] as Record<string, any>[],
    logs: [] as Record<string, any>[],
    challenges: [] as Record<string, any>[],
    rawLockCalls: [] as string[],
    failNextLogInsert: false,
    doorCounter: 0,
  };

  const applySelect = (row: Record<string, any>, select?: Record<string, boolean>) => {
    if (!select) return { ...row };
    const out: Record<string, any> = {};
    for (const [key, keep] of Object.entries(select)) {
      if (keep) out[key] = row[key];
    }
    return out;
  };

  const client: any = {
    __state: state,
    __reset: () => {
      state.doors = [];
      state.logs = [];
      state.challenges = [];
      state.rawLockCalls = [];
      state.failNextLogInsert = false;
      state.doorCounter = 0;
    },
    parcelDoor: {
      findUnique: jest.fn(async ({ where, select }: any) => {
        const found = state.doors.find((d) => d.id === where.id) ?? null;
        return found ? applySelect(found, select) : null;
      }),
      findMany: jest.fn(async ({ where, take, select }: any = {}) => {
        let rows = state.doors.filter((d) =>
          where?.blockHeight !== undefined ? d.blockHeight === where.blockHeight : true
        );
        rows = rows.slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        if (typeof take === 'number') rows = rows.slice(0, take);
        return rows.map((r) => applySelect(r, select));
      }),
      count: jest.fn(async ({ where }: any = {}) =>
        state.doors.filter((d) =>
          where?.blockHeight !== undefined ? d.blockHeight === where.blockHeight : true
        ).length
      ),
      create: jest.fn(async ({ data }: any) => {
        const now = new Date();
        const row = {
          id: `door_mock_${++state.doorCounter}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        state.doors.push(row);
        return { ...row };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = state.doors.find((d) => d.id === where.id);
        if (!row) throw new Error(`ParcelDoor not found: ${where.id}`);
        Object.assign(row, data, { updatedAt: new Date() });
        return { ...row };
      }),
    },
    doorVisitLog: {
      findFirst: jest.fn(async ({ where, orderBy, select }: any) => {
        let rows = state.logs.filter((r) => {
          if (where?.doorId !== undefined && r.doorId !== where.doorId) return false;
          if (where?.seq !== undefined && r.seq !== where.seq) return false;
          return true;
        });
        if (orderBy?.seq === 'desc') rows = rows.slice().sort((a, b) => b.seq - a.seq);
        if (orderBy?.seq === 'asc') rows = rows.slice().sort((a, b) => a.seq - b.seq);
        return rows[0] ? applySelect(rows[0], select) : null;
      }),
      findMany: jest.fn(async ({ where, orderBy, take }: any = {}) => {
        let rows = state.logs.filter((r) => {
          if (where?.doorId !== undefined && r.doorId !== where.doorId) return false;
          if (where?.seq?.gt !== undefined && !(r.seq > where.seq.gt)) return false;
          if (where?.seq?.lt !== undefined && !(r.seq < where.seq.lt)) return false;
          return true;
        });
        if (orderBy?.seq === 'asc') rows = rows.slice().sort((a, b) => a.seq - b.seq);
        if (orderBy?.seq === 'desc') rows = rows.slice().sort((a, b) => b.seq - a.seq);
        if (typeof take === 'number') rows = rows.slice(0, take);
        return rows.map((r) => ({ ...r }));
      }),
      create: jest.fn(async ({ data }: any) => {
        if (state.failNextLogInsert) {
          state.failNextLogInsert = false;
          throw new Error('simulated DoorVisitLog insert failure');
        }
        const row = { ...data };
        state.logs.push(row);
        return { ...row };
      }),
    },
    challenge: {
      create: jest.fn(async ({ data }: any) => {
        const row = {
          id: `chal_${state.challenges.length + 1}`,
          consumedAt: null,
          createdAt: new Date(),
          ...data,
        };
        state.challenges.push(row);
        return { ...row };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const c of state.challenges) {
          if (where.challenge !== undefined && c.challenge !== where.challenge) continue;
          if (where.address !== undefined && c.address !== where.address) continue;
          if (where.purpose !== undefined && c.purpose !== where.purpose) continue;
          if (where.consumedAt === null && c.consumedAt !== null) continue;
          if (where.expiresAt?.gt !== undefined && !(c.expiresAt > where.expiresAt.gt)) continue;
          Object.assign(c, data);
          count += 1;
        }
        return { count };
      }),
    },
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      state.rawLockCalls.push(sql);
      const doorId = values[0];
      const found = state.doors.find((d) => d.id === doorId);
      return found ? [{ id: found.id }] : [];
    }),
    $transaction: jest.fn(async (fn: (tx: any) => Promise<any>) => {
      const snapshot = state.logs.map((r) => ({ ...r }));
      try {
        return await fn(client);
      } catch (err) {
        state.logs = snapshot;
        throw err;
      }
    }),
  };

  return { __esModule: true, default: client, prisma: client };
});

jest.mock('@/lib/bip322-verify', () => ({
  verifyBip322Signature: (...args: unknown[]) => mockVerifyBip322Signature(...args),
}));

jest.mock('@/lib/ownership-gate', () => ({
  requireLiveBlockOwner: (...args: unknown[]) => mockRequireLiveBlockOwner(...args),
  requireVerifiedBlock: (...args: unknown[]) => mockRequireVerifiedBlock(...args),
  gateDenialResponse: (gate: { status: number; reason?: string; code?: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { NextResponse } = require('next/server');
    return NextResponse.json(
      {
        success: false,
        error: gate.reason ?? 'Not authorized for this block',
        code: gate.code,
      },
      {
        status: gate.status,
        headers: {
          'Cache-Control': 'no-store',
          ...(gate.status === 503 ? { 'Retry-After': '15' } : {}),
        },
      }
    );
  },
}));

jest.mock('@/lib/api-rate-limit', () => ({
  enforceRateLimit: (...args: unknown[]) => mockEnforceRateLimit(...args),
  AUTH_VERIFY_LIMIT: 20,
  WORLD_WRITE_LIMIT: 60,
}));

import prisma from '@/lib/prisma';
import { GET as getDoors, POST as createDoor } from '@/app/api/v1/blocks/[height]/doors/route';
import { PATCH as patchDoor } from '@/app/api/v1/blocks/[height]/doors/[doorId]/route';
import { POST as postChallenge } from '@/app/api/v1/blocks/[height]/doors/[doorId]/challenge/route';
import { POST as postOpen } from '@/app/api/v1/blocks/[height]/doors/[doorId]/open/route';
import { GET as getLog } from '@/app/api/v1/blocks/[height]/doors/[doorId]/log/route';
import { buildKnockMessage, buildPassMessage } from '@/lib/doors/crypto';
import { TEST_ATTESTATION_SEED_HEX } from '../app/doors-ui-fixtures';
import type { SignedDoorPass } from '@/lib/doors/types';

const mockPrisma = prisma as any;

const BLOCK = 840000;
const FAKE_OWNER = 'bc1qfakeowner000000000000000000000000000001';
const FAKE_BUYER = 'bc1qfakebuyer000000000000000000000000000002';
const FAKE_GUEST = 'bc1qfakeguest000000000000000000000000000003';
const FAKE_PASS_GUEST = 'bc1qfakepassguest00000000000000000000000004';
const FAKE_STRANGER = 'bc1qfakestranger000000000000000000000000005';
const FAKE_SECRET = 'FAKE_SECRET_VAULT_PAYLOAD_999';

let currentLiveOwner: string | 'unavailable' = FAKE_OWNER;

function makeReq(body?: Record<string, unknown>, opts: { url?: string; auth?: string } = {}): any {
  const url = opts.url ?? `http://localhost/api/v1/blocks/${BLOCK}/doors`;
  return {
    url,
    nextUrl: { searchParams: new URL(url).searchParams },
    headers: {
      get: (name: string) => {
        if (name.toLowerCase() === 'authorization') return opts.auth ?? null;
        return null;
      },
    },
    json: async () => body ?? {},
  };
}

function paramsOf<T extends Record<string, string>>(p: T): { params: Promise<T> } {
  return { params: Promise.resolve(p) };
}

async function seedDoorViaPost(): Promise<string> {
  const res: any = await createDoor(
    makeReq(
      {
        parcelTxIndex: 7,
        label: 'Vault Entrance',
        allowList: [FAKE_GUEST],
        revokedPassIds: ['pass_revoked_001'],
        insidePayload: FAKE_SECRET,
        posX: 1.5,
        posY: 0,
        posZ: -2.25,
        rotY: 90,
        widthM: 1.2,
        heightM: 2.2,
      },
      { auth: 'Bearer bg_vfy_fake_owner' }
    ),
    paramsOf({ height: String(BLOCK) })
  );
  expect(res.status).toBe(201);
  return res.body.data.door.id as string;
}

async function requestKnock(doorId: string, visitorAddress: string): Promise<string> {
  const res: any = await postChallenge(
    makeReq({ visitorAddress }),
    paramsOf({ height: String(BLOCK), doorId })
  );
  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  expect(res.body.data.purpose).toBe('door.enter');
  return res.body.data.knockMessage as string;
}

beforeEach(() => {
  process.env.BG_DOOR_ENABLED = 'true';
  // Round 8: knocking needs the attestation key; a made-up test seed (never a real key).
  process.env.BG_DOOR_ATTESTATION_KEY = TEST_ATTESTATION_SEED_HEX;

  mockPrisma.__reset();
  currentLiveOwner = FAKE_OWNER;

  jest.clearAllMocks();
  mockEnforceRateLimit.mockResolvedValue({ response: null, headers: { 'X-RateLimit-Limit': '60' } });

  mockVerifyBip322Signature.mockImplementation((_addr: string, _msg: string, sig: string) => {
    return typeof sig === 'string' && sig.startsWith('VALID_SIG_');
  });

  mockRequireLiveBlockOwner.mockImplementation(async (wallet: string) => {
    if (currentLiveOwner === 'unavailable') {
      return {
        ok: false,
        status: 503,
        code: 'onchain_unavailable',
        reason: 'On-chain ownership could not be confirmed right now.',
      };
    }
    if (wallet === currentLiveOwner) {
      return { ok: true, status: 200, walletAddress: wallet };
    }
    return { ok: false, status: 403, code: 'ownership_lost', reason: 'Block is not held by this wallet on-chain.' };
  });

  mockRequireVerifiedBlock.mockImplementation(async (req: any) => {
    const auth = req.headers.get('authorization');
    if (auth === 'Bearer bg_vfy_fake_owner') {
      if (currentLiveOwner === 'unavailable') {
        return { ok: false, status: 503, code: 'onchain_unavailable', reason: 'Indexer down' };
      }
      if (currentLiveOwner !== FAKE_OWNER) {
        return { ok: false, status: 403, code: 'ownership_lost', reason: 'Not owner anymore' };
      }
      return { ok: true, status: 200, walletAddress: FAKE_OWNER };
    }
    if (auth === 'Bearer bg_vfy_fake_buyer' && currentLiveOwner === FAKE_BUYER) {
      return { ok: true, status: 200, walletAddress: FAKE_BUYER };
    }
    return { ok: false, status: 403, code: 'ownership_lost', reason: 'Not authorized for this block' };
  });

  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.BG_DOOR_ENABLED;
  delete process.env.BG_DOOR_ATTESTATION_KEY;
});

describe('doors API — feature flag off', () => {
  it('returns { enabled: false } on GET routes and 503 on all writes when BG_DOOR_ENABLED !== "true"', async () => {
    process.env.BG_DOOR_ENABLED = 'false';

    const listRes: any = await getDoors(makeReq(), paramsOf({ height: String(BLOCK) }));
    expect(listRes.status).toBe(200);
    expect(listRes.body).toEqual({ success: true, data: { enabled: false, doors: [] } });

    const logRes: any = await getLog(
      makeReq(undefined, { auth: 'Bearer bg_vfy_fake_owner' }),
      paramsOf({ height: String(BLOCK), doorId: 'door_mock_1' })
    );
    expect(logRes.status).toBe(200);
    expect(logRes.body.data.enabled).toBe(false);

    const createRes: any = await createDoor(
      makeReq({ parcelTxIndex: 1 }, { auth: 'Bearer bg_vfy_fake_owner' }),
      paramsOf({ height: String(BLOCK) })
    );
    expect(createRes.status).toBe(503);
    expect(createRes.body.success).toBe(false);

    const patchRes: any = await patchDoor(
      makeReq({ label: 'Nope' }, { auth: 'Bearer bg_vfy_fake_owner' }),
      paramsOf({ height: String(BLOCK), doorId: 'door_mock_1' })
    );
    expect(patchRes.status).toBe(503);

    const chalRes: any = await postChallenge(
      makeReq({ visitorAddress: FAKE_GUEST }),
      paramsOf({ height: String(BLOCK), doorId: 'door_mock_1' })
    );
    expect(chalRes.status).toBe(503);

    const openRes: any = await postOpen(
      makeReq({ visitorAddress: FAKE_GUEST, knockMessage: 'x', visitorSignature: 'y' }),
      paramsOf({ height: String(BLOCK), doorId: 'door_mock_1' })
    );
    expect(openRes.status).toBe(503);
    expect(mockEnforceRateLimit).toHaveBeenCalledTimes(6);
  });
});

describe('doors API — public GET secrecy & owner permissions', () => {
  it('GET /doors returns geometry, label, enabled, and locked only — never leaks allowList, revokedPassIds, or insidePayload', async () => {
    await seedDoorViaPost();

    const res: any = await getDoors(makeReq(), paramsOf({ height: String(BLOCK) }));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.enabled).toBe(true);
    expect(res.body.data.doors).toHaveLength(1);

    const door = res.body.data.doors[0];
    expect(Object.keys(door).sort()).toEqual([
      'blockHeight',
      'enabled',
      'geometry',
      'id',
      'label',
      'locked',
      'parcelTxIndex',
    ]);
    expect(door.locked).toBe(true);
    expect(door.label).toBe('Vault Entrance');
    expect(door.geometry).toEqual({ posX: 1.5, posY: 0, posZ: -2.25, rotY: 90, widthM: 1.2, heightM: 2.2 });

    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('allowList');
    expect(serialized).not.toContain('revokedPassIds');
    expect(serialized).not.toContain('insidePayload');
    expect(serialized).not.toContain('policyOwnerAddress');
    expect(serialized).not.toContain(FAKE_SECRET);
    expect(serialized).not.toContain(FAKE_GUEST);
  });

  it('non-owner PATCH and GET /log return 403', async () => {
    const doorId = await seedDoorViaPost();

    const patchRes: any = await patchDoor(
      makeReq({ label: 'Hacked' }, { auth: 'Bearer bg_vfy_not_owner' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(patchRes.status).toBe(403);
    expect(patchRes.body.success).toBe(false);

    const logRes: any = await getLog(
      makeReq(undefined, { auth: 'Bearer bg_vfy_not_owner' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(logRes.status).toBe(403);
    expect(logRes.body.success).toBe(false);
  });
});

describe('doors API — open flow, policy, crypto, and failure modes', () => {
  it('owner opens, allow-listed visitor opens, owner-signed pass opens, and unlisted visitor is denied (403) yet logged', async () => {
    const doorId = await seedDoorViaPost();

    // 1. Owner opens
    const ownerKnock = await requestKnock(doorId, FAKE_OWNER);
    const ownerOpen: any = await postOpen(
      makeReq({
        visitorAddress: FAKE_OWNER,
        knockMessage: ownerKnock,
        visitorSignature: 'VALID_SIG_OWNER',
      }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(ownerOpen.status).toBe(200);
    expect(ownerOpen.body.success).toBe(true);
    expect(ownerOpen.body.data.open).toBe(true);
    expect(ownerOpen.body.data.authMethod).toBe('owner');
    expect(ownerOpen.body.data.insidePayload).toBe(FAKE_SECRET);
    expect(ownerOpen.body.data.receipt.seq).toBe(1);
    expect(mockPrisma.__state.rawLockCalls.some((sql: string) => sql.includes('FOR UPDATE'))).toBe(true);

    // 2. Allow-listed visitor opens
    const guestKnock = await requestKnock(doorId, FAKE_GUEST);
    const guestOpen: any = await postOpen(
      makeReq({
        visitorAddress: FAKE_GUEST,
        knockMessage: guestKnock,
        visitorSignature: 'VALID_SIG_GUEST',
      }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(guestOpen.status).toBe(200);
    expect(guestOpen.body.data.open).toBe(true);
    expect(guestOpen.body.data.authMethod).toBe('allowlist');
    expect(guestOpen.body.data.insidePayload).toBe(FAKE_SECRET);
    expect(guestOpen.body.data.receipt.seq).toBe(2);
    expect(guestOpen.body.data.receipt.prevHash).toBe(ownerOpen.body.data.receipt.entryHash);

    // 3. Valid owner-signed pass opens
    const pass: SignedDoorPass = {
      v: 1,
      blockHeight: BLOCK,
      parcelTxIndex: 7,
      doorId,
      visitorAddress: FAKE_PASS_GUEST,
      ownerAddress: FAKE_OWNER,
      passId: 'pass_valid_001',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      ownerSignature: 'VALID_SIG_PASS_OWNER',
    };
    const passKnock = await requestKnock(doorId, FAKE_PASS_GUEST);
    const passOpen: any = await postOpen(
      makeReq({
        visitorAddress: FAKE_PASS_GUEST,
        knockMessage: passKnock,
        visitorSignature: 'VALID_SIG_PASS_GUEST',
        pass,
      }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(passOpen.status).toBe(200);
    expect(passOpen.body.data.open).toBe(true);
    expect(passOpen.body.data.authMethod).toBe('owner_pass');
    expect(passOpen.body.data.insidePayload).toBe(FAKE_SECRET);
    expect(passOpen.body.data.receipt.seq).toBe(3);
    expect(passOpen.body.data.receipt.passId).toBe('pass_valid_001');

    // Verify BIP-322 was called with the canonical pass text
    const expectedPassMsg = buildPassMessage({
      v: 1,
      blockHeight: BLOCK,
      parcelTxIndex: 7,
      doorId,
      visitorAddress: FAKE_PASS_GUEST,
      ownerAddress: FAKE_OWNER,
      passId: 'pass_valid_001',
      expiresAt: pass.expiresAt,
    });
    expect(mockVerifyBip322Signature).toHaveBeenCalledWith(FAKE_OWNER, expectedPassMsg, 'VALID_SIG_PASS_OWNER');

    // 4. Unlisted visitor denied (403) and still logged as deny
    const strangerKnock = await requestKnock(doorId, FAKE_STRANGER);
    const strangerOpen: any = await postOpen(
      makeReq({
        visitorAddress: FAKE_STRANGER,
        knockMessage: strangerKnock,
        visitorSignature: 'VALID_SIG_STRANGER',
      }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(strangerOpen.status).toBe(403);
    expect(strangerOpen.body.success).toBe(false);
    expect(JSON.stringify(strangerOpen.body)).not.toContain(FAKE_SECRET);

    // Owner reads log and sees all 4 rows with intact hash chain
    const logRes: any = await getLog(
      makeReq(undefined, { auth: 'Bearer bg_vfy_fake_owner' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(logRes.status).toBe(200);
    expect(logRes.body.data.chainValid).toBe(true);
    expect(logRes.body.data.logs).toHaveLength(4);
    expect(logRes.body.data.logs[3].decision).toBe('deny');
    expect(logRes.body.data.logs[3].authMethod).toBe('denied');
    expect(logRes.body.data.logs[3].visitorAddress).toBe(FAKE_STRANGER);

    // Tampering a stored row causes GET /log to report chainValid: false
    mockPrisma.__state.logs[1].decision = 'deny';
    const tamperedLogRes: any = await getLog(
      makeReq(undefined, { auth: 'Bearer bg_vfy_fake_owner' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(tamperedLogRes.status).toBe(200);
    expect(tamperedLogRes.body.data.chainValid).toBe(false);
  });

  it('returns 401 on bad BIP-322 signature', async () => {
    const doorId = await seedDoorViaPost();
    const knock = await requestKnock(doorId, FAKE_OWNER);

    const res: any = await postOpen(
      makeReq({
        visitorAddress: FAKE_OWNER,
        knockMessage: knock,
        visitorSignature: 'BAD_SIG_NOT_VALID',
      }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
    expect(mockPrisma.__state.logs).toHaveLength(0);
  });

  it('returns 401 on replayed, expired, or wrong-door nonce', async () => {
    const doorId = await seedDoorViaPost();
    const knock = await requestKnock(doorId, FAKE_OWNER);

    // Wrong door rejects with 401 without burning the nonce
    const wrongDoorRes: any = await postOpen(
      makeReq({ visitorAddress: FAKE_OWNER, knockMessage: knock, visitorSignature: 'VALID_SIG_1' }),
      paramsOf({ height: String(BLOCK), doorId: 'door_other_999' })
    );
    expect(wrongDoorRes.status).toBe(401);

    // First valid use succeeds
    const first: any = await postOpen(
      makeReq({ visitorAddress: FAKE_OWNER, knockMessage: knock, visitorSignature: 'VALID_SIG_1' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(first.status).toBe(200);

    // Replay returns 401 and does not append a second log row
    const replay: any = await postOpen(
      makeReq({ visitorAddress: FAKE_OWNER, knockMessage: knock, visitorSignature: 'VALID_SIG_1' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(replay.status).toBe(401);
    expect(mockPrisma.__state.logs).toHaveLength(1);

    // Expired DB challenge row returns 401
    const dbExpiredKnock = await requestKnock(doorId, FAKE_OWNER);
    mockPrisma.__state.challenges[mockPrisma.__state.challenges.length - 1].expiresAt = new Date(Date.now() - 10_000);
    const dbExpiredRes: any = await postOpen(
      makeReq({ visitorAddress: FAKE_OWNER, knockMessage: dbExpiredKnock, visitorSignature: 'VALID_SIG_2' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(dbExpiredRes.status).toBe(401);

    // Expired knockMessage timestamp returns 401
    const pastKnock = buildKnockMessage({
      blockHeight: BLOCK,
      parcelTxIndex: 7,
      doorId,
      visitorAddress: FAKE_OWNER,
      nonce: 'cd'.repeat(32),
      issuedAt: '2020-01-01T00:00:00.000Z',
      expiresAt: '2020-01-01T00:05:00.000Z',
    });
    const pastRes: any = await postOpen(
      makeReq({ visitorAddress: FAKE_OWNER, knockMessage: pastKnock, visitorSignature: 'VALID_SIG_3' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(pastRes.status).toBe(401);
  });

  it('returns 403 for expired or revoked passes (and logs both as deny)', async () => {
    const doorId = await seedDoorViaPost();

    const expiredPass: SignedDoorPass = {
      v: 1,
      blockHeight: BLOCK,
      parcelTxIndex: 7,
      doorId,
      visitorAddress: FAKE_PASS_GUEST,
      ownerAddress: FAKE_OWNER,
      passId: 'pass_expired_001',
      expiresAt: '2020-01-01T00:00:00.000Z',
      ownerSignature: 'VALID_SIG_PASS_OWNER',
    };
    const knock1 = await requestKnock(doorId, FAKE_PASS_GUEST);
    const res1: any = await postOpen(
      makeReq({
        visitorAddress: FAKE_PASS_GUEST,
        knockMessage: knock1,
        visitorSignature: 'VALID_SIG_GUEST',
        pass: expiredPass,
      }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(res1.status).toBe(403);
    expect(JSON.stringify(res1.body)).not.toContain(FAKE_SECRET);

    // Owner revokes another pass via PATCH
    const patchRes: any = await patchDoor(
      makeReq({ revokedPassIds: ['pass_revoked_001', 'pass_revoked_002'] }, { auth: 'Bearer bg_vfy_fake_owner' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(patchRes.status).toBe(200);

    const revokedPass: SignedDoorPass = {
      v: 1,
      blockHeight: BLOCK,
      parcelTxIndex: 7,
      doorId,
      visitorAddress: FAKE_PASS_GUEST,
      ownerAddress: FAKE_OWNER,
      passId: 'pass_revoked_002',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      ownerSignature: 'VALID_SIG_PASS_OWNER',
    };
    const knock2 = await requestKnock(doorId, FAKE_PASS_GUEST);
    const res2: any = await postOpen(
      makeReq({
        visitorAddress: FAKE_PASS_GUEST,
        knockMessage: knock2,
        visitorSignature: 'VALID_SIG_GUEST',
        pass: revokedPass,
      }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(res2.status).toBe(403);
    expect(mockPrisma.__state.logs).toHaveLength(2);
    expect(mockPrisma.__state.logs.every((l: Record<string, any>) => l.decision === 'deny')).toBe(true);
  });

  it('denies allow-listed visitor and old-owner pass with 403 after block is sold, while new buyer opens', async () => {
    const doorId = await seedDoorViaPost();

    // Block transfers to FAKE_BUYER
    currentLiveOwner = FAKE_BUYER;

    const guestKnock = await requestKnock(doorId, FAKE_GUEST);
    const guestRes: any = await postOpen(
      makeReq({ visitorAddress: FAKE_GUEST, knockMessage: guestKnock, visitorSignature: 'VALID_SIG_GUEST' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(guestRes.status).toBe(403);
    expect(JSON.stringify(guestRes.body)).not.toContain(FAKE_SECRET);

    const oldOwnerPass: SignedDoorPass = {
      v: 1,
      blockHeight: BLOCK,
      parcelTxIndex: 7,
      doorId,
      visitorAddress: FAKE_PASS_GUEST,
      ownerAddress: FAKE_OWNER,
      passId: 'pass_old_owner_001',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      ownerSignature: 'VALID_SIG_OLD_OWNER',
    };
    const passKnock = await requestKnock(doorId, FAKE_PASS_GUEST);
    const passRes: any = await postOpen(
      makeReq({
        visitorAddress: FAKE_PASS_GUEST,
        knockMessage: passKnock,
        visitorSignature: 'VALID_SIG_PASS_GUEST',
        pass: oldOwnerPass,
      }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(passRes.status).toBe(403);

    // New buyer opens immediately as live owner
    const buyerKnock = await requestKnock(doorId, FAKE_BUYER);
    const buyerRes: any = await postOpen(
      makeReq({ visitorAddress: FAKE_BUYER, knockMessage: buyerKnock, visitorSignature: 'VALID_SIG_BUYER' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(buyerRes.status).toBe(200);
    expect(buyerRes.body.data.open).toBe(true);
    expect(buyerRes.body.data.authMethod).toBe('owner');
  });

  it('returns 503 and never opens when indexers are unavailable', async () => {
    const doorId = await seedDoorViaPost();
    currentLiveOwner = 'unavailable';

    const knock = await requestKnock(doorId, FAKE_OWNER);
    const res: any = await postOpen(
      makeReq({ visitorAddress: FAKE_OWNER, knockMessage: knock, visitorSignature: 'VALID_SIG_OWNER' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.data).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(FAKE_SECRET);
  });

  it('returns 503 and never returns open when DoorVisitLog insert fails', async () => {
    const doorId = await seedDoorViaPost();
    const knock = await requestKnock(doorId, FAKE_OWNER);
    mockPrisma.__state.failNextLogInsert = true;

    const res: any = await postOpen(
      makeReq({ visitorAddress: FAKE_OWNER, knockMessage: knock, visitorSignature: 'VALID_SIG_OWNER' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.data).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('"open":true');
    expect(JSON.stringify(res.body)).not.toContain(FAKE_SECRET);
    expect(mockPrisma.__state.logs).toHaveLength(0);
  });
});

describe('GET /log order=desc (newest first, before paging)', () => {
  async function seedVisits(n: number): Promise<string> {
    const doorId = await seedDoorViaPost();
    for (let i = 0; i < n; i++) {
      const who = i % 2 === 0 ? FAKE_OWNER : FAKE_STRANGER;
      const knock = await requestKnock(doorId, who);
      const res: any = await postOpen(
        makeReq({ visitorAddress: who, knockMessage: knock, visitorSignature: `VALID_SIG_${i}` }),
        paramsOf({ height: String(BLOCK), doorId })
      );
      expect([200, 403]).toContain(res.status);
    }
    return doorId;
  }

  const logUrl = (doorId: string, q: string) => `http://localhost/api/v1/blocks/${BLOCK}/doors/${doorId}/log?${q}`;
  const readLog = (doorId: string, q: string): Promise<any> =>
    getLog(makeReq(undefined, { url: logUrl(doorId, q), auth: 'Bearer bg_vfy_fake_owner' }), paramsOf({ height: String(BLOCK), doorId }));

  it('returns the newest rows first, pages with before, and checks the page and its link to the row before it', async () => {
    const doorId = await seedVisits(7);
    const first = await readLog(doorId, 'order=desc&limit=3');
    expect(first.status).toBe(200);
    expect(first.body.data.logs.map((r: any) => r.seq)).toEqual([7, 6, 5]);
    expect(first.body.data.chainValid).toBe(true);
    expect(first.body.data.chainHead).toBe(first.body.data.logs[0].entryHash);

    const second = await readLog(doorId, 'order=desc&limit=3&before=5');
    expect(second.body.data.logs.map((r: any) => r.seq)).toEqual([4, 3, 2]);
    expect(second.body.data.chainValid).toBe(true);
    const last = await readLog(doorId, 'order=desc&limit=3&before=2');
    expect(last.body.data.logs.map((r: any) => r.seq)).toEqual([1]);
    expect(last.body.data.chainValid).toBe(true);
  });

  it('reports a tampered row inside the page, and a broken link to the row before the page', async () => {
    const doorId = await seedVisits(6);
    // seq 5 is an owner visit (allow); rewriting it to deny breaks its hash.
    mockPrisma.__state.logs.find((r: any) => r.seq === 5).decision = 'deny';
    const inPage = await readLog(doorId, 'order=desc&limit=3');
    expect(inPage.body.data.chainValid).toBe(false);
    expect(inPage.body.data.chainError.brokenAt).toBe(5);

    mockPrisma.__state.logs.find((r: any) => r.seq === 5).decision = 'allow';
    mockPrisma.__state.logs.find((r: any) => r.seq === 3).entryHash = 'sha256:' + 'f'.repeat(64);
    const link = await readLog(doorId, 'order=desc&limit=3');
    expect(link.body.data.chainValid).toBe(false);
    expect(link.body.data.chainError.brokenAt).toBe(4);
  });

  it('keeps ascending order as the default and rejects mixed or bad paging', async () => {
    const doorId = await seedVisits(3);
    const asc = await readLog(doorId, 'limit=2');
    expect(asc.body.data.logs.map((r: any) => r.seq)).toEqual([1, 2]);
    expect((await readLog(doorId, 'order=asc&after=1')).body.data.logs.map((r: any) => r.seq)).toEqual([2, 3]);
    expect((await readLog(doorId, 'order=sideways')).status).toBe(400);
    expect((await readLog(doorId, 'order=desc&after=1')).status).toBe(400);
    expect((await readLog(doorId, 'before=2')).status).toBe(400);
    expect((await readLog(doorId, 'order=desc&before=0')).status).toBe(400);
    expect((await readLog(doorId, 'order=desc&before=x')).status).toBe(400);
  });

  it('is owner-only like the ascending mode', async () => {
    const doorId = await seedVisits(1);
    const res: any = await getLog(
      makeReq(undefined, { url: logUrl(doorId, 'order=desc'), auth: 'Bearer bg_vfy_not_owner' }),
      paramsOf({ height: String(BLOCK), doorId })
    );
    expect(res.status).toBe(403);
  });
});
