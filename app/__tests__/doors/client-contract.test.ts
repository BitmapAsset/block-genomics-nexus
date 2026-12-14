/**
 * Contract: the browser client (`lib/doors/client.ts`) against the REAL door
 * route handlers and services. `fetch` is wired to the route modules; only
 * Prisma (in memory), BIP-322, the ownership gate and the rate limiter are
 * mocked, exactly as in routes.test.ts. No hand-written response fixtures, so a
 * shape mismatch between client and server fails here.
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
  const state = { doors: [] as any[], logs: [] as any[], challenges: [] as any[], doorCounter: 0 };
  const pick = (row: any, select?: Record<string, boolean>) => {
    if (!select) return { ...row };
    const out: any = {};
    for (const [k, keep] of Object.entries(select)) if (keep) out[k] = row[k];
    return out;
  };
  const client: any = {
    __state: state,
    __reset: () => {
      state.doors = [];
      state.logs = [];
      state.challenges = [];
      state.doorCounter = 0;
    },
    parcelDoor: {
      findUnique: async ({ where, select }: any) => {
        const f = state.doors.find((d) => d.id === where.id);
        return f ? pick(f, select) : null;
      },
      findMany: async ({ where, take, select }: any = {}) => {
        let rows = state.doors.filter((d) => (where?.blockHeight !== undefined ? d.blockHeight === where.blockHeight : true));
        if (typeof take === 'number') rows = rows.slice(0, take);
        return rows.map((r) => pick(r, select));
      },
      count: async ({ where }: any = {}) => state.doors.filter((d) => d.blockHeight === where?.blockHeight).length,
      create: async ({ data }: any) => {
        const now = new Date();
        const row = { id: `door_mock_${++state.doorCounter}`, ...data, createdAt: now, updatedAt: now };
        state.doors.push(row);
        return { ...row };
      },
      update: async ({ where, data }: any) => {
        const row = state.doors.find((d) => d.id === where.id);
        Object.assign(row, data, { updatedAt: new Date() });
        return { ...row };
      },
    },
    doorVisitLog: {
      findFirst: async ({ where, orderBy, select }: any) => {
        let rows = state.logs.filter(
          (r) => (where?.doorId === undefined || r.doorId === where.doorId) && (where?.seq === undefined || r.seq === where.seq),
        );
        if (orderBy?.seq === 'desc') rows = rows.slice().sort((a, b) => b.seq - a.seq);
        return rows[0] ? pick(rows[0], select) : null;
      },
      findMany: async ({ where, orderBy, take }: any = {}) => {
        let rows = state.logs.filter(
          (r) =>
            (where?.doorId === undefined || r.doorId === where.doorId) &&
            (where?.seq?.gt === undefined || r.seq > where.seq.gt) &&
            (where?.seq?.lt === undefined || r.seq < where.seq.lt),
        );
        if (orderBy?.seq === 'asc') rows = rows.slice().sort((a, b) => a.seq - b.seq);
        if (orderBy?.seq === 'desc') rows = rows.slice().sort((a, b) => b.seq - a.seq);
        if (typeof take === 'number') rows = rows.slice(0, take);
        return rows.map((r) => ({ ...r }));
      },
      create: async ({ data }: any) => {
        state.logs.push({ ...data });
        return { ...data };
      },
    },
    challenge: {
      create: async ({ data }: any) => {
        const row = { id: `chal_${state.challenges.length + 1}`, consumedAt: null, createdAt: new Date(), ...data };
        state.challenges.push(row);
        return { ...row };
      },
      updateMany: async ({ where, data }: any) => {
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
      },
    },
    $queryRaw: async (_s: TemplateStringsArray, ...values: unknown[]) => {
      const f = state.doors.find((d) => d.id === values[0]);
      return f ? [{ id: f.id }] : [];
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(client),
  };
  return { __esModule: true, default: client, prisma: client };
});

jest.mock('@/lib/bip322-verify', () => ({
  verifyBip322Signature: (...args: unknown[]) => mockVerifyBip322Signature(...args),
}));

jest.mock('@/lib/ownership-gate', () => ({
  requireLiveBlockOwner: (...args: unknown[]) => mockRequireLiveBlockOwner(...args),
  requireVerifiedBlock: (...args: unknown[]) => mockRequireVerifiedBlock(...args),
  // The real denial body (round 3: not hand-written).
  gateDenialResponse: (gate: unknown) => jest.requireActual('@/lib/ownership-gate').gateDenialResponse(gate),
}));
// Loaded by the real ownership-gate module; never called here.
jest.mock('@/lib/onchain/bitmap-ownership', () => ({ verifyBlockOwnedBy: async () => ({ verified: false }) }));

jest.mock('@/lib/api-rate-limit', () => ({
  enforceRateLimit: (...args: unknown[]) => mockEnforceRateLimit(...args),
  AUTH_VERIFY_LIMIT: 20,
  WORLD_WRITE_LIMIT: 60,
}));

import prisma from '@/lib/prisma';
import { GET as getDoors, POST as postDoors } from '@/app/api/v1/blocks/[height]/doors/route';
import { POST as postChallenge } from '@/app/api/v1/blocks/[height]/doors/[doorId]/challenge/route';
import { POST as postOpen } from '@/app/api/v1/blocks/[height]/doors/[doorId]/open/route';
import { GET as getLog } from '@/app/api/v1/blocks/[height]/doors/[doorId]/log/route';
import { createDoor, fetchDoorLog, knock, listDoors } from '@/lib/doors/client';
import { parseKnockMessage } from '@/lib/doors/crypto';
import {
  DENY_REASON,
  FAKE_OWNER,
  FAKE_STRANGER,
  GATE_DENIAL,
  HEIGHT,
  TOKEN,
  challengeData,
  doorRecord,
  logRouteAnswer,
  openData,
  visitLog,
} from '../app/doors-ui-fixtures';

/** fetch → the route module for that path, with a request object like routes.test.ts's makeReq. */
async function routeFetch(input: unknown, init?: RequestInit): Promise<Response> {
  const path = String(input);
  const url = `http://localhost${path}`;
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  const req: any = {
    url,
    nextUrl: { searchParams: new URL(url).searchParams },
    headers: {
      get: (name: string) => {
        const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
        return key ? headers[key] : null;
      },
    },
    json: async () => body,
  };
  const m = new URL(url).pathname.match(/^\/api\/v1\/blocks\/(\d+)\/doors(?:\/([^/]+)(?:\/(challenge|open|log))?)?$/);
  if (!m) throw new Error(`no route for ${path}`);
  const [, height, doorId, tail] = m;
  const params = { params: Promise.resolve(doorId ? { height, doorId: decodeURIComponent(doorId) } : { height }) } as any;
  let res: any;
  if (!doorId && method === 'GET') res = await getDoors(req, params);
  else if (!doorId && method === 'POST') res = await postDoors(req, params);
  else if (tail === 'challenge' && method === 'POST') res = await postChallenge(req, params);
  else if (tail === 'open' && method === 'POST') res = await postOpen(req, params);
  else if (tail === 'log' && method === 'GET') res = await getLog(req, params);
  else throw new Error(`no handler for ${method} ${path}`);
  const map: Map<string, string> = res.headers;
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    headers: { get: (n: string) => map.get(n) ?? null },
    json: res.json,
  } as unknown as Response;
}

let sigCounter = 0;
const signValid = async () => `VALID_SIG_${++sigCounter}`;

beforeEach(() => {
  process.env.BG_DOOR_ENABLED = 'true';
  delete process.env.BG_DOOR_ATTESTATION_KEY;
  (prisma as any).__reset();
  jest.clearAllMocks();
  global.fetch = jest.fn(routeFetch) as unknown as typeof fetch;
  mockEnforceRateLimit.mockResolvedValue({ response: null, headers: {} });
  mockVerifyBip322Signature.mockImplementation((_a: string, _m: string, sig: string) => typeof sig === 'string' && sig.startsWith('VALID_SIG_'));
  mockRequireLiveBlockOwner.mockImplementation(async (wallet: string) =>
    wallet === FAKE_OWNER
      ? { ok: true, status: 200, walletAddress: wallet }
      : { ok: false, status: 403, code: 'ownership_lost', reason: 'Block is not held by this wallet on-chain.' },
  );
  mockRequireVerifiedBlock.mockImplementation(async (req: any) =>
    req.headers.get('authorization') === `Bearer ${TOKEN}`
      ? { ok: true, status: 200, walletAddress: FAKE_OWNER }
      : { ok: false, status: 403, code: 'ownership_lost', reason: 'Not authorized for this block' },
  );
});

afterAll(() => {
  delete process.env.BG_DOOR_ENABLED;
});

async function addDoor() {
  const r = await createDoor({ height: HEIGHT, token: TOKEN, parcelTxIndex: 3, label: 'Front gate' });
  if (r.kind !== 'ok') throw new Error(`create failed: ${JSON.stringify(r)}`);
  return r.door;
}

describe('client ↔ real door routes', () => {
  it('R2-1 createDoor reads the real { door } answer: id, label and parcel come back, and the list has it', async () => {
    const r = await createDoor({ height: HEIGHT, token: TOKEN, parcelTxIndex: 3, label: 'Front gate' });
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.door.id).toBe('door_mock_1');
    expect(r.door.label).toBe('Front gate');
    expect(r.door.parcelTxIndex).toBe(3);
    expect(r.door).not.toHaveProperty('allowList');
    const list = await listDoors(HEIGHT);
    expect(list).toEqual({ kind: 'ok', doors: [expect.objectContaining({ id: 'door_mock_1', label: 'Front gate', locked: true })] });
  });

  it('R2-4 createDoor without a valid session: unauthorized with the server message', async () => {
    const r = await createDoor({ height: HEIGHT, token: 'bg_vfy_expired', parcelTxIndex: 1, label: 'x' });
    expect(r).toEqual({ kind: 'unauthorized', message: 'Not authorized for this block' });
  });

  it('knock: the holder opens with a real receipt; a stranger is refused with the policy reason', async () => {
    const door = await addDoor();
    const opened = await knock({ height: HEIGHT, doorId: door.id, visitorAddress: FAKE_OWNER, signMessage: signValid });
    expect(opened.kind).toBe('opened');
    if (opened.kind === 'opened') {
      expect(opened.authMethod).toBe('owner');
      expect(opened.receipt.decision).toBe('allow');
      expect(opened.receipt.seq).toBe(1);
      expect(opened.knockMessage).toContain(`Visitor: ${FAKE_OWNER}`);
    }
    const refused = await knock({ height: HEIGHT, doorId: door.id, visitorAddress: FAKE_STRANGER, signMessage: signValid });
    expect(refused.kind).toBe('refused');
    // R3-N3: the fixtures' deny copy is the policy's own.
    if (refused.kind === 'refused') expect(refused.reason).toBe(DENY_REASON);
    const bad = await knock({ height: HEIGHT, doorId: door.id, visitorAddress: FAKE_OWNER, signMessage: async () => 'BAD_SIG' });
    expect(bad).toEqual({ kind: 'error', message: 'Invalid visitor BIP-322 signature' });
  });

  it('R2-5 the log shows the newest visits first after more than one page (205 visits)', async () => {
    const door = await addDoor();
    for (let i = 0; i < 205; i++) {
      const who = i % 2 === 0 ? FAKE_OWNER : FAKE_STRANGER;
      const r = await knock({ height: HEIGHT, doorId: door.id, visitorAddress: who, signMessage: signValid });
      expect(r.kind === 'opened' || r.kind === 'refused').toBe(true);
    }
    const log = await fetchDoorLog({ height: HEIGHT, doorId: door.id, token: TOKEN });
    expect(log.kind).toBe('ok');
    if (log.kind !== 'ok') return;
    expect(log.logs[0].seq).toBe(205);
    expect(log.logs).toHaveLength(50);
    expect(log.logs[49].seq).toBe(156);
    expect(log.chainValid).toBe(true);
    // R3-N1: one newest-first request, and the result says it is not the whole log.
    const urls = (global.fetch as jest.Mock).mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/log'));
    expect(urls).toEqual([`/api/v1/blocks/${HEIGHT}/doors/${door.id}/log?order=desc&limit=50`]);
    expect(log.wholeLog).toBe(false);
  });

  it('R2-5 log without a valid session: unauthorized with the server message', async () => {
    const door = await addDoor();
    const log = await fetchDoorLog({ height: HEIGHT, doorId: door.id, token: 'bg_vfy_expired' });
    expect(log).toEqual({ kind: 'unauthorized', message: 'Not authorized for this block' });
  });

  it('server flag off: list, knock and log all report disabled', async () => {
    const door = await addDoor();
    delete process.env.BG_DOOR_ENABLED;
    expect(await listDoors(HEIGHT)).toEqual({ kind: 'disabled' });
    expect(await knock({ height: HEIGHT, doorId: door.id, visitorAddress: FAKE_OWNER, signMessage: signValid })).toEqual({ kind: 'disabled' });
    expect(await fetchDoorLog({ height: HEIGHT, doorId: door.id, token: TOKEN })).toEqual({ kind: 'disabled' });
  });

  it('R3-N3 a real 429 from the real rate limiter reads as a plain wait line', async () => {
    const hits = new Map<string, number>();
    const counter = {
      hit: async (key: string) => {
        const n = (hits.get(key) ?? 0) + 1;
        hits.set(key, n);
        return n;
      },
    };
    const real = jest.requireActual('@/lib/api-rate-limit');
    mockEnforceRateLimit.mockImplementation((req: unknown, opts: Record<string, unknown>) => real.enforceRateLimit(req, { ...opts, counter }));
    seedFixtureLog([]);
    let last: Awaited<ReturnType<typeof knock>> | null = null;
    for (let i = 0; i < 21; i++) {
      last = await knock({ height: HEIGHT, doorId: doorRecord().id, visitorAddress: FAKE_STRANGER, signMessage: signValid });
    }
    expect(last).toEqual({ kind: 'error', message: expect.stringMatching(/^Too many tries in a short time\. Wait \d+ seconds and try again\.$/) });
  });

  it('R3-N3 a real gate denial (ownership-gate.gateDenialResponse) reaches add and log as unauthorized with its text', async () => {
    seedFixtureLog(visitLog(1));
    expect(await createDoor({ height: HEIGHT, token: 'bg_vfy_other', parcelTxIndex: 1, label: 'x' })).toEqual({
      kind: 'unauthorized',
      message: GATE_DENIAL.error,
    });
    expect(await fetchDoorLog({ height: HEIGHT, doorId: doorRecord().id, token: 'bg_vfy_other' })).toEqual({
      kind: 'unauthorized',
      message: GATE_DENIAL.error,
    });
  });
});

/** Seed the in-memory db with the fixtures' door and chained rows (DB shape: occurredAt as a Date). */
function seedFixtureLog(entries: ReturnType<typeof visitLog>) {
  const state = (prisma as any).__state;
  state.doors.push({ ...doorRecord() });
  for (const e of entries) state.logs.push({ ...e, occurredAt: new Date(e.occurredAt) });
}

async function realLog(q: string, auth: string | null = `Bearer ${TOKEN}`) {
  const res = await routeFetch(`/api/v1/blocks/${HEIGHT}/doors/${doorRecord().id}/log${q ? `?${q}` : ''}`, {
    headers: auth ? { Authorization: auth } : {},
  });
  return { status: res.status, body: JSON.parse(JSON.stringify(await res.json())) };
}

describe('R3-N1 the newest-first log through the real route', () => {
  it('one request; a row edited inside the page, or a broken link to the visit before it, is reported', async () => {
    const rows = visitLog(60);
    seedFixtureLog(rows);
    const ok = await fetchDoorLog({ height: HEIGHT, doorId: doorRecord().id, token: TOKEN });
    expect(ok).toMatchObject({ kind: 'ok', wholeLog: false, chainValid: true });
    if (ok.kind === 'ok') expect(ok.logs.map((e) => e.seq).slice(0, 2)).toEqual([60, 59]);

    const state = (prisma as any).__state;
    state.logs.find((r: any) => r.seq === 30).visitorSignature = 'EDITED';
    expect(await fetchDoorLog({ height: HEIGHT, doorId: doorRecord().id, token: TOKEN })).toMatchObject({ chainValid: false });
    state.logs.find((r: any) => r.seq === 30).visitorSignature = 'SIG_TEST_30';
    state.logs.find((r: any) => r.seq === 10).entryHash = 'sha256:' + 'e'.repeat(64);
    expect(await fetchDoorLog({ height: HEIGHT, doorId: doorRecord().id, token: TOKEN })).toMatchObject({ chainValid: false });
  });

  it('a log of at most 50 visits is the whole log', async () => {
    seedFixtureLog(visitLog(7));
    expect(await fetchDoorLog({ height: HEIGHT, doorId: doorRecord().id, token: TOKEN })).toMatchObject({
      kind: 'ok',
      wholeLog: true,
      chainValid: true,
    });
  });
});

describe('R3-N3 the fixtures match the real routes', () => {
  const QUERIES = [
    '',
    'limit=2',
    'after=1&limit=2',
    'after=6',
    'order=asc&after=3',
    'order=desc',
    'order=desc&limit=3',
    'order=desc&before=4&limit=2',
    'order=desc&before=2',
    'order=desc&before=99',
    'order=sideways',
    'after=x',
    'after=-1',
    'before=2',
    'order=desc&after=1',
    'order=desc&before=0',
    'limit=0',
    'limit=201',
  ];

  it.each(QUERIES)('GET /log?%s: same status and body as log/route.ts', async (q) => {
    const rows = visitLog(6);
    seedFixtureLog(rows);
    const real = await realLog(q);
    const fixture = logRouteAnswer(rows, `/x?${q}`, `Bearer ${TOKEN}`);
    expect(fixture).not.toBe('network');
    if (fixture === 'network') return;
    expect({ status: fixture.status, body: fixture.body }).toEqual(real);
  });

  it('the same for a tampered row and for a session that does not hold the block', async () => {
    const rows = visitLog(6);
    rows[3] = { ...rows[3], decision: 'allow' };
    seedFixtureLog(rows);
    for (const q of ['', 'order=desc&limit=2', 'order=desc&before=6&limit=3']) {
      const fixture = logRouteAnswer(rows, `/x?${q}`, `Bearer ${TOKEN}`);
      if (fixture === 'network') throw new Error('unreachable');
      expect({ status: fixture.status, body: fixture.body }).toEqual(await realLog(q));
    }
    const denied = logRouteAnswer(rows, '/x', 'Bearer bg_vfy_other');
    if (denied === 'network') throw new Error('unreachable');
    expect({ status: denied.status, body: denied.body }).toEqual(await realLog('', 'Bearer bg_vfy_other'));
  });

  it('challenge: the fixture has the real fields, a 64-hex nonce, a normalized visitor, and parses as canonical knock text', async () => {
    seedFixtureLog([]);
    const res = await routeFetch(`/api/v1/blocks/${HEIGHT}/doors/${doorRecord().id}/challenge`, {
      method: 'POST',
      body: JSON.stringify({ visitorAddress: FAKE_OWNER.toUpperCase() }),
    });
    const real = (await res.json()).data;
    const fixture = challengeData(FAKE_OWNER.toUpperCase());
    expect(Object.keys(fixture).sort()).toEqual(Object.keys(real).sort());
    expect(fixture.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(real.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(fixture.visitorAddress).toBe(real.visitorAddress);
    expect(parseKnockMessage(fixture.knockMessage)).not.toBeNull();
    expect(parseKnockMessage(real.knockMessage)).not.toBeNull();
  });

  it('open: the fixture receipt has the real receipt fields, and authMethod follows the entry', async () => {
    seedFixtureLog([]);
    const real = await knock({ height: HEIGHT, doorId: doorRecord().id, visitorAddress: FAKE_OWNER, signMessage: signValid });
    if (real.kind !== 'opened') throw new Error(`expected opened, got ${real.kind}`);
    const entry = visitLog(1)[0];
    expect(Object.keys(openData(entry).receipt).sort()).toEqual(Object.keys(real.receipt).sort());
    expect(openData(entry).authMethod).toBe(real.authMethod);
    expect(openData({ ...entry, authMethod: 'allowlist' }).authMethod).toBe('allowlist');
    expect(openData({ ...entry, authMethod: 'owner_pass' }).authMethod).toBe('owner_pass');
  });
});
