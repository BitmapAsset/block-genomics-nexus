/**
 * The server side of the post-quantum signature (`BG_EVENT_PQ_SIGNING_KEY`):
 * emission signs both signatures inside the transaction and stores the
 * ML-DSA-65 one; a set but unusable key publishes nothing (counted, logged,
 * shown by the health route); a failed signature rolls the event back; the
 * proof serves the stored signature and never signs on read; the keys file and
 * the health route stay exactly as before while the feature is off.
 *
 * In-memory store (`helpers/event-store.ts`) plus a `blockEventPqSig` model
 * added here. The real-Postgres side is `__tests__/db/block-events-pq-pg.test.ts`.
 * All seeds are made up for the test (repeated bytes).
 */

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number; headers?: Record<string, string> }) => ({
      body,
      status: init?.status ?? 200,
      json: async () => body,
      headers: new Map(Object.entries(init?.headers ?? {})),
    }),
  },
}));
jest.mock('@/lib/api-rate-limit', () => ({ enforceRateLimit: async () => ({ response: null, headers: {} }) }));

import * as core from '@/lib/block-event-core';
import { emitBlockEvent, eventStats, getEventProof, pqPublishOptions, __resetBlockEventsState } from '@/lib/block-events';
import { derivePqKeyPair } from '@/lib/pq-sig';
import { GET as keysGet } from '@/app/.well-known/bg-event-keys.json/route';
import { GET as healthGet } from '@/app/api/v1/health/events/route';
import { createEventStore } from '../helpers/event-store';
import { GOLDEN } from '../fixtures/block-event-pq-golden';

/* eslint-disable @typescript-eslint/no-explicit-any */
const BLOCK = 718840;
const ED_SEED = '7f'.repeat(32); // made-up test seed
const PQ_SEED = '41'.repeat(32); // made-up test seed
const PQ = derivePqKeyPair(new Uint8Array(32).fill(0x41));
const system = { type: 'system' as const, id: null, handle: null };
const moved = { block: BLOCK, kind: 'deed.moved' as const, actor: system, payload: { holder: 'bc1pnew' } };
const OLD_ROW_KEYS = [
  'actorHandle', 'actorId', 'actorType', 'attestation', 'attestationKid', 'block', 'hash', 'id', 'kind', 'payload',
  'payloadHash', 'prev', 'proofMessage', 'proofSignature', 'seq', 'signerAddress', 'signerScheme', 'summary', 'ts',
];

/** The in-memory store plus a `blockEventPqSig` table, visible inside transactions too. */
function storeWithPq() {
  const db = createEventStore();
  const pqRows: any[] = [];
  const pqModel = {
    create: async ({ data }: any) => {
      if (pqRows.some((r) => r.eventId === data.eventId)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      pqRows.push({ ...data });
      return { ...data };
    },
    findUnique: async ({ where }: any) => {
      const r = pqRows.find((x) => x.eventId === where.eventId);
      return r ? { ...r } : null;
    },
  };
  const inner = db.$transaction;
  db.$transaction = (fn: (tx: any) => Promise<any>, opts: any) => inner((tx: any) => fn({ ...tx, blockEventPqSig: pqModel }), opts);
  db.blockEventPqSig = pqModel;
  db.__pqRows = pqRows;
  return db;
}

async function json(res: Response | any): Promise<any> {
  return typeof res.json === 'function' ? res.json() : res.body;
}

beforeEach(() => {
  __resetBlockEventsState();
  process.env.BG_EVENTS_ENABLED = 'true';
  process.env.BG_EVENT_SIGNING_KEY = ED_SEED;
  delete process.env.BG_EVENT_PQ_SIGNING_KEY;
  delete process.env.BG_EVENT_PQ_REQUIRED_FROM;
  jest.restoreAllMocks();
});

afterAll(() => {
  for (const k of ['BG_EVENTS_ENABLED', 'BG_EVENT_SIGNING_KEY', 'BG_EVENT_PQ_SIGNING_KEY', 'BG_EVENT_PQ_REQUIRED_FROM']) delete process.env[k];
});

describe('feature off (BG_EVENT_PQ_SIGNING_KEY unset, empty or blank)', () => {
  it.each([undefined, '', '   '])('%j: the row has exactly the old fields, nothing is written to the new table, no pqSig', async (v) => {
    if (v !== undefined) process.env.BG_EVENT_PQ_SIGNING_KEY = v;
    const db = storeWithPq();
    const create = jest.spyOn(db.blockEvent, 'create');
    const e = await emitBlockEvent(moved, db);
    expect(e).not.toBeNull();
    expect(Object.keys((create.mock.calls[0] as any[])[0].data).sort()).toEqual(OLD_ROW_KEYS);
    expect(db.__pqRows).toHaveLength(0);
    const read = jest.spyOn(db.blockEventPqSig, 'findUnique');
    const proof = await getEventProof(BLOCK, e!.id, db);
    expect('pqSig' in (proof as object)).toBe(false);
    // Never configured: the proof read does not even look at the new table.
    expect(read).not.toHaveBeenCalled();
  });

  it('a stored row reads back as the same proof bytes origin/main served', async () => {
    const row = JSON.parse(GOLDEN.storedRow);
    const db = { blockEvent: { findUnique: async () => ({ ...row, ts: new Date(row.ts) }) } };
    expect(JSON.stringify(await getEventProof(BLOCK, row.id, db))).toBe(GOLDEN.storedProof);
  });

  it('the keys file and the health route are exactly as before', async () => {
    expect(JSON.stringify(await json(keysGet()))).toBe(GOLDEN.keysDoc);
    const h = await json(await healthGet({ nextUrl: new URL('http://t/api/v1/health/events'), headers: new Headers() } as any));
    expect(Object.keys(h.data).sort()).toEqual(['backoffUntil', 'emitted', 'enabled', 'lastLossAt', 'lost', 'note', 'scope', 'since']);
  });
});

describe('feature on', () => {
  beforeEach(() => {
    process.env.BG_EVENT_PQ_SIGNING_KEY = PQ_SEED;
  });

  it('stores the ML-DSA-65 signature with the event; the proof carries it and verifies against the keys file', async () => {
    const db = storeWithPq();
    const e = await emitBlockEvent(moved, db);
    expect(e).not.toBeNull();
    expect(db.__pqRows).toHaveLength(1);
    expect(db.__pqRows[0]).toMatchObject({ eventId: e!.id, alg: 'ML-DSA-65', kid: PQ.kid });
    expect(db.__pqRows[0].sig).toHaveLength(3309);
    const proof = (await getEventProof(BLOCK, e!.id, db)) as core.EventProof;
    expect(proof.pqSig).toMatchObject({ alg: 'ML-DSA-65', kid: PQ.kid });
    const doc = await json(keysGet());
    expect(doc.keys.map((k: any) => k.alg)).toEqual(['ed25519', 'ML-DSA-65']);
    expect(core.verifyEventProof(proof, doc)).toMatchObject({ ok: true, checks: { attestation: true, pqSig: true } });
    // The public event is unchanged: no pqSig on it.
    expect('pqSig' in proof.event).toBe(false);
  });

  it('never signs on read: two reads give the stored bytes (a fresh hedged signature would differ)', async () => {
    const db = storeWithPq();
    const e = await emitBlockEvent(moved, db);
    const sign = jest.spyOn(core, 'signEventPq');
    const a = (await getEventProof(BLOCK, e!.id, db)) as core.EventProof;
    const b = (await getEventProof(BLOCK, e!.id, db)) as core.EventProof;
    expect(sign).not.toHaveBeenCalled();
    expect(a.pqSig!.sig).toBe(b.pqSig!.sig);
    expect(Buffer.from(a.pqSig!.sig, 'base64').equals(Buffer.from(db.__pqRows[0].sig))).toBe(true);
  });

  it('a signature that fails rolls the event back: no row, counted, logged; the next event continues the chain', async () => {
    const db = storeWithPq();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(core, 'signEventPq').mockImplementationOnce(() => {
      throw new Error('simulated RNG failure');
    });
    expect(await emitBlockEvent(moved, db)).toBeNull();
    expect(db.__rows).toHaveLength(0);
    expect(db.__pqRows).toHaveLength(0);
    expect(eventStats().lost).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    const next = await emitBlockEvent(moved, db);
    expect(next).toMatchObject({ seq: 1, prev: core.GENESIS_PREV });
  });

  it('a signature that does not verify under its own key is not stored', async () => {
    const db = storeWithPq();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(core, 'signEventPq').mockImplementationOnce((k, ev, att) => {
      const good = (jest.requireActual('@/lib/block-event-core') as typeof core).signEventPq(k, ev, att);
      const bytes = Buffer.from(good.sig, 'base64');
      bytes[10] ^= 1;
      return { ...good, sig: bytes.toString('base64') };
    });
    expect(await emitBlockEvent(moved, db)).toBeNull();
    expect(db.__rows).toHaveLength(0);
  });

  it('health shows signing on with the key id, and no key material', async () => {
    const h = await json(await healthGet({ nextUrl: new URL('http://t/api/v1/health/events'), headers: new Headers() } as any));
    expect(h.data.pq).toMatchObject({ signing: 'on', kid: PQ.kid, error: null, requiredFrom: null });
    expect(JSON.stringify(h)).not.toContain(PQ_SEED);
  });
});

describe('set but unusable: an error, never Ed25519 alone', () => {
  it.each([
    ['not a seed', 'not-a-seed'],
    ['31 bytes', '41'.repeat(31)],
    ['the Ed25519 seed', ED_SEED],
  ])('%s: no event, no transaction, counted, logged without the value, shown by health', async (_n, raw) => {
    process.env.BG_EVENT_PQ_SIGNING_KEY = raw;
    const db = storeWithPq();
    const tx = jest.spyOn(db, '$transaction');
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await emitBlockEvent(moved, db)).toBeNull();
    expect(tx).not.toHaveBeenCalled();
    expect(db.__rows).toHaveLength(0);
    expect(eventStats()).toMatchObject({ lost: 1, lastLossKind: 'deed.moved' });
    expect(err).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(err.mock.calls)).not.toContain(raw);
    const h = await json(await healthGet({ nextUrl: new URL('http://t/api/v1/health/events'), headers: new Headers() } as any));
    expect(h.data.pq).toMatchObject({ signing: 'error', kid: null, failures: 1 });
    expect(JSON.stringify(h)).not.toContain(raw);
    // The keys file does not publish a key it cannot use.
    expect((await json(keysGet())).keys.map((k: any) => k.alg)).toEqual(['ed25519']);
  });

  it('a missing key after the published cutover is the same error', async () => {
    process.env.BG_EVENT_PQ_REQUIRED_FROM = '2020-01-01T00:00:00.000Z';
    const db = storeWithPq();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await emitBlockEvent(moved, db)).toBeNull();
    expect(eventStats().lost).toBe(1);
    expect((await json(keysGet())).pqRequiredFrom).toBe('2020-01-01T00:00:00.000Z');
  });

  it('a cutover in the future without a key: events still publish classically, and the cutover is announced', async () => {
    process.env.BG_EVENT_PQ_REQUIRED_FROM = '2999-01-01T00:00:00.000Z';
    expect(await emitBlockEvent(moved, storeWithPq())).not.toBeNull();
    expect((await json(keysGet())).pqRequiredFrom).toBe('2999-01-01T00:00:00.000Z');
  });

  it('an unparseable cutover is an error too', async () => {
    process.env.BG_EVENT_PQ_SIGNING_KEY = PQ_SEED;
    process.env.BG_EVENT_PQ_REQUIRED_FROM = 'next june';
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await emitBlockEvent(moved, storeWithPq())).toBeNull();
    expect(eventStats().lost).toBe(1);
  });

  it('the new table missing (migration not applied) with the key set: no event, counted, no back-off for every event', async () => {
    process.env.BG_EVENT_PQ_SIGNING_KEY = PQ_SEED;
    const db = storeWithPq();
    db.blockEventPqSig.create = async () => {
      throw Object.assign(new Error('The table `public.BlockEventPqSig` does not exist in the current database.'), { code: 'P2021' });
    };
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await emitBlockEvent(moved, db)).toBeNull();
    expect(eventStats()).toMatchObject({ lost: 1, backoffUntil: null });
  });
});

describe('proof read once post-quantum is configured: the store failing is an error, never a proof without pqSig', () => {
  beforeEach(() => {
    process.env.BG_EVENT_PQ_SIGNING_KEY = PQ_SEED;
  });

  it('table missing: the read fails (503 in the route) and every other event is not backed off', async () => {
    const db = storeWithPq();
    const e = await emitBlockEvent(moved, db);
    db.blockEventPqSig.findUnique = async () => {
      throw Object.assign(new Error('The table `public.BlockEventPqSig` does not exist in the current database.'), { code: 'P2021', meta: { table: 'public.BlockEventPqSig' } });
    };
    await expect(getEventProof(BLOCK, e!.id, db)).rejects.toThrow(/BlockEventPqSig/);
    expect(eventStats().backoffUntil).toBeNull();
  });

  it('a client without the model fails; any other read error is not swallowed', async () => {
    const db = storeWithPq();
    const e = await emitBlockEvent(moved, db);
    db.blockEventPqSig.findUnique = async () => {
      throw new Error('connection reset');
    };
    await expect(getEventProof(BLOCK, e!.id, db)).rejects.toThrow('connection reset');
    const noModel = { blockEvent: db.blockEvent };
    await expect(getEventProof(BLOCK, e!.id, noModel)).rejects.toThrow(/store unavailable/);
  });

  it('the table-missing check also reads Prisma meta.table when the message names no table', async () => {
    const db = storeWithPq();
    db.blockEventPqSig.create = async () => {
      throw Object.assign(new Error('The table does not exist in the current database.'), { code: 'P2021', meta: { table: 'public.BlockEventPqSig' } });
    };
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await emitBlockEvent(moved, db)).toBeNull();
    expect(eventStats()).toMatchObject({ lost: 1, backoffUntil: null });
  });
});

describe('cutover and publication edge cases', () => {
  it('an emit that crosses the cutover without a key does not commit an Ed25519-only event', async () => {
    process.env.BG_EVENT_PQ_REQUIRED_FROM = new Date(Date.now() + 300).toISOString();
    const db = storeWithPq();
    // The transaction starts after the cutover (the config was read before it).
    const inner = db.$transaction;
    db.$transaction = async (fn: any, opts: any) => {
      await new Promise((r) => setTimeout(r, 600));
      return inner(fn, opts);
    };
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await emitBlockEvent(moved, db)).toBeNull();
    expect(db.__rows).toHaveLength(0);
    expect(eventStats().lost).toBe(1);
  });

  it('a malformed BG_EVENT_PQ_REQUIRED_FROM refuses events but keeps the live key published', async () => {
    process.env.BG_EVENT_PQ_SIGNING_KEY = PQ_SEED;
    process.env.BG_EVENT_PQ_REQUIRED_FROM = '2027-06-01T00:00:00';
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await emitBlockEvent(moved, storeWithPq())).toBeNull();
    const doc = await json(keysGet());
    expect(doc.keys.map((k: any) => [k.alg, k.kid])).toEqual([['ed25519', expect.any(String)], ['ML-DSA-65', PQ.kid]]);
    expect('pqRequiredFrom' in doc).toBe(false);
  });

  it('the publish options carry the public key only, a copy, never the secret key', () => {
    process.env.BG_EVENT_PQ_SIGNING_KEY = PQ_SEED;
    const o = pqPublishOptions()!;
    expect(Object.keys(o.key!).sort()).toEqual(['kid', 'publicKey']);
    expect(Buffer.from(o.key!.publicKey).equals(Buffer.from(PQ.publicKey))).toBe(true);
    o.key!.publicKey[0] ^= 1;
    expect(Buffer.from(pqPublishOptions()!.key!.publicKey).equals(Buffer.from(PQ.publicKey))).toBe(true);
  });
});
