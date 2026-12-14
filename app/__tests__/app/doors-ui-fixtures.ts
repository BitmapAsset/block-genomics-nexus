/**
 * Fixtures for the Doors UI tests, built from the server's own code: rows go
 * through `toPublicDoor` / `toOwnerDoor`, knock text through `buildKnockMessage`,
 * log rows are chained with `computeDoorLogEntryHash` and checked with
 * `verifyDoorLogChain` the way `getDoorVisitLogs` pages them, and every answer
 * is typed with the service's return type (tsc fails on any drift).
 * Not a test file (no `.test.`). Test files that import it must polyfill
 * TextEncoder for `@/lib/block-event-core` (see block-doors.test.tsx).
 * Addresses are the made-up ones of __tests__/doors/.
 */

import { buildKnockMessage, computeDoorLogEntryHash, verifyDoorLogChain } from '@/lib/doors/crypto';
import {
  DOOR_CHALLENGE_PURPOSE,
  DOOR_GENESIS_PREV_HASH,
  DOOR_LOG_PAGE_MAX,
  toOwnerDoor,
  toPublicDoor,
  type DoorReceipt,
  type DoorVisitLogEntry,
  type ParcelDoorRecord,
} from '@/lib/doors/types';
import type {
  createParcelDoor,
  getDoorVisitLogs,
  issueDoorChallenge,
  listPublicDoors,
  OpenDoorSuccessData,
} from '@/lib/doors/server';

type OkData<F extends (...a: never[]) => Promise<unknown>> = Extract<Awaited<ReturnType<F>>, { ok: true }>['data'];

export const FAKE_OWNER = 'bc1qfakeowner000000000000000000000000000001';
export const FAKE_STRANGER = 'bc1qfakestranger000000000000000000000000005';
export const HEIGHT = 720143;
export const DOOR_ID = 'door_test_0001';
export const TOKEN = 'bg_vfy_fake_owner';

export function doorRecord(over: Partial<ParcelDoorRecord> = {}): ParcelDoorRecord {
  return {
    id: DOOR_ID,
    blockHeight: HEIGHT,
    parcelTxIndex: 3,
    label: 'Front gate',
    policyOwnerAddress: FAKE_OWNER,
    allowList: [],
    revokedPassIds: [],
    insidePayload: null,
    posX: 0,
    posY: 0,
    posZ: 0,
    rotY: 0,
    widthM: 1.2,
    heightM: 2.2,
    enabled: true,
    createdAt: new Date('2026-12-14T00:00:00.000Z'),
    updatedAt: new Date('2026-12-14T00:00:00.000Z'),
    ...over,
  };
}

/** GET /doors data (listPublicDoors). */
export function listData(records: ParcelDoorRecord[]): OkData<typeof listPublicDoors> {
  return { enabled: true, doors: records.map(toPublicDoor) };
}

/** POST /doors data (createParcelDoor): `{ door: OwnerDoor }`. */
export function createData(record: ParcelDoorRecord): OkData<typeof createParcelDoor> {
  return { door: toOwnerDoor(record) };
}

const ISSUED = '2026-12-17T09:29:30.000Z';
const EXPIRES = '2026-12-17T09:34:30.000Z';

/** POST /challenge data (issueDoorChallenge), with the canonical knock text. */
export function challengeData(visitorAddress: string, record: ParcelDoorRecord = doorRecord(), nonce = 'nonce-test-1'): OkData<typeof issueDoorChallenge> {
  return {
    nonce,
    knockMessage: buildKnockMessage({
      blockHeight: record.blockHeight,
      parcelTxIndex: record.parcelTxIndex,
      doorId: record.id,
      visitorAddress,
      nonce,
      issuedAt: ISSUED,
      expiresAt: EXPIRES,
    }),
    purpose: DOOR_CHALLENGE_PURPOSE,
    doorId: record.id,
    blockHeight: record.blockHeight,
    parcelTxIndex: record.parcelTxIndex,
    visitorAddress,
    issuedAt: ISSUED,
    expiresAt: EXPIRES,
  };
}

/** A hash-chained visit log for one door; visit i (1-based) by `who(i)`, allowed when `allow(i)`. */
export function visitLog(
  count: number,
  who: (seq: number) => string = (s) => (s % 2 === 1 ? FAKE_OWNER : FAKE_STRANGER),
  record: ParcelDoorRecord = doorRecord(),
): DoorVisitLogEntry[] {
  const out: DoorVisitLogEntry[] = [];
  let prev = DOOR_GENESIS_PREV_HASH;
  for (let seq = 1; seq <= count; seq++) {
    const visitor = who(seq);
    const allowed = visitor === record.policyOwnerAddress;
    const hashed = {
      id: `log_test_${seq}`,
      doorId: record.id,
      blockHeight: record.blockHeight,
      parcelTxIndex: record.parcelTxIndex,
      seq,
      visitorAddress: visitor,
      decision: allowed ? ('allow' as const) : ('deny' as const),
      authMethod: allowed ? ('owner' as const) : ('denied' as const),
      passId: null,
      passOwnerAddress: null,
      passSignature: null,
      knockMessage: challengeData(visitor, record, `nonce-test-${seq}`).knockMessage,
      visitorSignature: `SIG_TEST_${seq}`,
      prevHash: prev,
      occurredAt: new Date(Date.UTC(2026, 11, 17, 9, 30, 0) + seq * 60_000).toISOString(),
    };
    const entryHash = computeDoorLogEntryHash(hashed);
    out.push({ ...hashed, entryHash, serverSig: null, serverKid: null });
    prev = entryHash;
  }
  return out;
}

/** GET /log data for one page, the way getDoorVisitLogs builds it (ascending seq, `after` paging, chain check). */
export function logPage(all: DoorVisitLogEntry[], after: number | null, limit = 100): OkData<typeof getDoorVisitLogs> {
  const logs = all.filter((e) => after === null || e.seq > after).slice(0, Math.min(limit, DOOR_LOG_PAGE_MAX));
  const pred = after !== null && after > 0 ? all.find((e) => e.seq === after) : undefined;
  const chain =
    logs.length === 0
      ? ({ ok: true, head: DOOR_GENESIS_PREV_HASH } as const)
      : after !== null && after > 0
        ? pred
          ? verifyDoorLogChain(logs, { prevHash: pred.entryHash, seq: after + 1 })
          : ({ ok: false, brokenAt: after, reason: 'missing predecessor' } as const)
        : verifyDoorLogChain(logs);
  return {
    enabled: true,
    doorId: all[0]?.doorId ?? DOOR_ID,
    blockHeight: HEIGHT,
    logs,
    chainValid: chain.ok,
    ...(chain.ok ? { chainHead: chain.head } : { chainError: { brokenAt: chain.brokenAt, reason: chain.reason } }),
  };
}

/** POST /open data (openDoor success): the receipt is the log row without the signed texts. */
export function openData(entry: DoorVisitLogEntry): OpenDoorSuccessData {
  const receipt: DoorReceipt = {
    id: entry.id,
    doorId: entry.doorId,
    blockHeight: entry.blockHeight,
    parcelTxIndex: entry.parcelTxIndex,
    seq: entry.seq,
    visitorAddress: entry.visitorAddress,
    decision: entry.decision,
    authMethod: entry.authMethod,
    passId: entry.passId,
    prevHash: entry.prevHash,
    entryHash: entry.entryHash,
    serverSig: entry.serverSig,
    serverKid: entry.serverKid,
    occurredAt: entry.occurredAt,
  };
  return { open: true, authMethod: 'owner', insidePayload: null, receipt };
}

// ── fetch mock ────────────────────────────────────────────────────────────

export type Reply = { status: number; body: unknown; headers?: Record<string, string> } | 'network';
export type Call = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null };

export const ok = (data: unknown, status = 200): Reply => ({ status, body: { success: true, data } });
export const fail = (status: number, error: string, code?: string, headers?: Record<string, string>): Reply => ({
  status,
  body: { success: false, error, ...(code ? { code } : {}) },
  headers,
});

export const listPath = (h = HEIGHT) => `/api/v1/blocks/${h}/doors`;
export const doorPath = (tail: 'challenge' | 'open' | 'log', id = DOOR_ID, h = HEIGHT) => `${listPath(h)}/${id}/${tail}`;

/** Installs a fetch mock; `on` adds a route (latest wins), a reply may be a function of the call or a promise. */
export function installFetch() {
  const routes: Array<{ method: string; path: string | RegExp; reply: Reply | ((c: Call) => Reply | Promise<Reply>) }> = [];
  const calls: Call[] = [];
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const call: Call = {
      url,
      method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    const route = routes.find(
      (r) => r.method === method && (typeof r.path === 'string' ? url.split('?')[0] === r.path : r.path.test(url)),
    );
    if (!route) throw new Error(`unexpected fetch ${method} ${url}`);
    const reply = typeof route.reply === 'function' ? await route.reply(call) : route.reply;
    if (reply === 'network') throw new TypeError('Failed to fetch');
    const headers = reply.headers ?? {};
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      headers: { get: (n: string) => headers[n] ?? headers[n.toLowerCase()] ?? null },
      json: async () => reply.body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return {
    calls,
    on(method: string, path: string | RegExp, reply: Reply | ((c: Call) => Reply | Promise<Reply>)) {
      routes.unshift({ method, path, reply });
    },
  };
}

/** A log route that pages like the server: reads `after` and `limit` from the query. */
export function logRoute(all: () => DoorVisitLogEntry[]) {
  return (c: Call): Reply => {
    const q = new URL(c.url, 'http://localhost').searchParams;
    const after = q.get('after');
    const limit = q.get('limit');
    return ok(logPage(all(), after === null ? null : Number(after), limit === null ? 100 : Number(limit)));
  };
}

/** A promise whose resolution the test controls. */
export function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
