/**
 * REAL POSTGRES — the post-quantum signature table (`BlockEventPqSig`,
 * migration 20261219120000) around a real transaction:
 *
 *   before the migration: with the feature off, events emit and proofs read
 *   exactly as today (the missing table is never a failure); with the key set,
 *   nothing is published and the event row is rolled back with the failed
 *   signature write;
 *   after the migration: the signature is stored in the emit transaction, the
 *   proof verifies, a failed signature rolls the event back with no gap in the
 *   chain, the table refuses UPDATE / DELETE / TRUNCATE and a wrong-size
 *   signature.
 *
 * Skipped unless BG_EVENTS_PG_TEST_URL points at a LOCAL throwaway server
 * (localhost / 127.0.0.1 only). Works in its own database (`bg_pq1_test`,
 * created on first use) so it never races the other db suites; both tables are
 * dropped and rebuilt from the real migrations on every run.
 * Seeds are made up for the test (repeated bytes).
 */

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {} }));

import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import * as core from '@/lib/block-event-core';
import { emitBlockEvent, eventStats, getEventProof, pqPublishOptions, systemKey, __resetBlockEventsState } from '@/lib/block-events';
import { RETIRED_SYSTEM_KEYS } from '@/lib/bg-event-retired-keys';

const URL_ = process.env.BG_EVENTS_PG_TEST_URL;
const local = !!URL_ && /^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)(:\d+)?\//.test(URL_);
const maybe = local ? describe : describe.skip;
const MIGRATIONS = path.join(__dirname, '..', '..', 'prisma', 'migrations');

function dbUrl(): string {
  const u = new URL(URL_ || 'postgresql://skip@127.0.0.1:1/skip');
  u.pathname = '/bg_pq1_test';
  return u.toString();
}

function splitSql(sql: string): string[] {
  const noComments = sql.replace(/^\s*--.*$/gm, '');
  const out: string[] = [];
  let cur = '';
  let inDollar = false;
  for (let i = 0; i < noComments.length; i++) {
    if (noComments.startsWith('$$', i)) {
      inDollar = !inDollar;
      cur += '$$';
      i++;
      continue;
    }
    const ch = noComments[i];
    if (ch === ';' && !inDollar) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

maybe('BlockEventPqSig on real Postgres', () => {
  let admin: PrismaClient;
  let db: PrismaClient;
  const system = { type: 'system' as const, id: null, handle: null };
  const moved = (block: number) => ({ block, kind: 'deed.moved' as const, actor: system, payload: { holder: 'bc1pnew' } });
  const apply = async (name: string) => {
    for (const stmt of splitSql(fs.readFileSync(path.join(MIGRATIONS, name, 'migration.sql'), 'utf8'))) await db.$executeRawUnsafe(stmt);
  };

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: URL_! } } });
    const exists = await admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM pg_database WHERE datname = 'bg_pq1_test'`);
    if (!exists[0]?.n) await admin.$executeRawUnsafe('CREATE DATABASE bg_pq1_test');
    await admin.$executeRawUnsafe(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $$`);
    db = new PrismaClient({ datasources: { db: { url: dbUrl() } } });
    await db.$executeRawUnsafe('DROP TABLE IF EXISTS "BlockEventPqSig" CASCADE');
    await db.$executeRawUnsafe('DROP TABLE IF EXISTS "BlockEvent" CASCADE');
    await apply('20261023180000_add_block_event');
    process.env.BG_EVENTS_ENABLED = 'true';
    process.env.BG_EVENT_SIGNING_KEY = '7f'.repeat(32);
  });

  beforeEach(() => {
    __resetBlockEventsState();
    delete process.env.BG_EVENT_PQ_SIGNING_KEY;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await db.$executeRawUnsafe('DROP TABLE IF EXISTS "BlockEventPqSig" CASCADE');
    await db.$executeRawUnsafe('DROP TABLE IF EXISTS "BlockEvent" CASCADE');
    await db.$disconnect();
    await admin.$disconnect();
    delete process.env.BG_EVENTS_ENABLED;
    delete process.env.BG_EVENT_SIGNING_KEY;
    delete process.env.BG_EVENT_PQ_SIGNING_KEY;
  });

  it('before the migration, feature off: emit and proof read work, the proof is today\'s, nothing is backed off', async () => {
    const e = await emitBlockEvent(moved(800001), db);
    expect(e).not.toBeNull();
    const proof = (await getEventProof(800001, e!.id, db)) as core.EventProof;
    expect(Object.keys(proof)).toEqual(['format', 'event', 'scheme', 'address', 'message', 'signature', 'payloadHash', 'attestation']);
    expect(core.verifyEventProof(proof, core.publishedKeys(systemKey())).ok).toBe(true);
    expect(eventStats()).toMatchObject({ lost: 0, backoffUntil: null });
  });

  it('before the migration, key set: nothing published, the event row rolled back with the failed signature write', async () => {
    process.env.BG_EVENT_PQ_SIGNING_KEY = '41'.repeat(32);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await emitBlockEvent(moved(800002), db)).toBeNull();
    expect(await db.blockEvent.count({ where: { block: 800002 } })).toBe(0);
    expect(eventStats()).toMatchObject({ lost: 1, backoffUntil: null });
  });

  describe('after the migration', () => {
    beforeAll(async () => {
      await apply('20261219120000_add_block_event_pq_sig');
    });

    it('the signature is stored with the event and the proof verifies against the keys file', async () => {
      process.env.BG_EVENT_PQ_SIGNING_KEY = '41'.repeat(32);
      const e = await emitBlockEvent(moved(800003), db);
      expect(e).not.toBeNull();
      const rows = await db.$queryRawUnsafe<Array<{ alg: string; kid: string; n: number }>>(
        `SELECT alg, kid, octet_length(sig)::int AS n FROM "BlockEventPqSig" WHERE "eventId" = $1`, e!.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ alg: 'ML-DSA-65', n: 3309 });
      const proof = (await getEventProof(800003, e!.id, db)) as core.EventProof;
      expect(proof.pqSig?.kid).toBe(rows[0].kid);
      const doc = core.publishedKeys(systemKey(), RETIRED_SYSTEM_KEYS, pqPublishOptions());
      expect(core.verifyEventProof(proof, doc)).toMatchObject({ ok: true, checks: { pqSig: true } });
    });

    it('an event with no signature row (feature off) still reads as today\'s proof', async () => {
      const e = await emitBlockEvent(moved(800004), db);
      const proof = (await getEventProof(800004, e!.id, db)) as core.EventProof;
      expect('pqSig' in proof).toBe(false);
    });

    it('a failed signature rolls the event back; the next event has no gap', async () => {
      process.env.BG_EVENT_PQ_SIGNING_KEY = '41'.repeat(32);
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      await emitBlockEvent(moved(800005), db);
      jest.spyOn(core, 'signEventPq').mockImplementationOnce(() => {
        throw new Error('simulated RNG failure');
      });
      expect(await emitBlockEvent(moved(800005), db)).toBeNull();
      const next = await emitBlockEvent(moved(800005), db);
      expect(next).toMatchObject({ seq: 2 });
      expect(await db.blockEvent.count({ where: { block: 800005 } })).toBe(2);
      expect(await db.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM "BlockEventPqSig" s JOIN "BlockEvent" e ON e.id = s."eventId" WHERE e.block = 800005`)).toEqual([{ n: 2 }]);
    });

    it('append-only, and only a 3,309-byte ML-DSA-65 signature fits', async () => {
      await expect(db.$executeRawUnsafe(`UPDATE "BlockEventPqSig" SET kid = 'bg-pq-0000000000000000'`)).rejects.toThrow(/append-only/);
      await expect(db.$executeRawUnsafe(`DELETE FROM "BlockEventPqSig"`)).rejects.toThrow(/append-only/);
      await expect(db.$executeRawUnsafe(`TRUNCATE "BlockEventPqSig"`)).rejects.toThrow(/append-only/);
      const e = await emitBlockEvent(moved(800006), db);
      await expect(db.$executeRawUnsafe(
        `INSERT INTO "BlockEventPqSig" ("eventId", alg, kid, sig) VALUES ($1, 'ML-DSA-65', 'bg-pq-0000000000000000', '\\x00'::bytea)`, e!.id)).rejects.toThrow(/sig_len/);
      await expect(db.$executeRawUnsafe(
        `INSERT INTO "BlockEventPqSig" ("eventId", alg, kid, sig) VALUES ('no-such-event', 'ML-DSA-65', 'bg-pq-0000000000000000', decode(repeat('00', 3309), 'hex'))`)).rejects.toThrow(/foreign key/);
    });
  });
});

if (!local) {
  it('skipped: BG_EVENTS_PG_TEST_URL is not a local throwaway database', () => {
    expect(local).toBe(false);
  });
}
