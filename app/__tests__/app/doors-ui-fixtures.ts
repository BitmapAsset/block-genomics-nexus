/**
 * Fixtures for the Doors UI tests, built from the server's own code: rows go
 * through `toPublicDoor` / `toOwnerDoor`, knock text through `buildKnockMessage`
 * (64-hex nonces, normalized addresses), log rows are chained with
 * `computeDoorLogEntryHash`, and every answer is typed with the service's return
 * type. `logRoute` mirrors `log/route.ts` (query checks, owner gate, both
 * orders) and `logPage` mirrors `getDoorVisitLogs`; client-contract.test.ts
 * compares them with the real route, so drift fails there.
 * Not a test file (no `.test.`). Test files that import it must polyfill
 * TextEncoder for `@/lib/block-event-core` (see block-doors.test.tsx).
 * Addresses are the made-up ones of __tests__/doors/.
 */

import {
  buildKnockMessage,
  computeDoorLogEntryHash,
  normalizeAddress,
  parseDoorAttestationKey,
  signDoorAttestation,
  verifyDoorLogChain,
} from '@/lib/doors/crypto';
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
/** policy.ts's reason for a visitor who is neither holder, nor listed, nor carrying a pass. */
export const DENY_REASON = 'Visitor is not authorized for this door';
/** The real gateDenialResponse body for a session that does not hold the block (ownership-gate.ts). */
export const GATE_DENIAL = { status: 403, error: 'Not authorized for this block', code: 'ownership_lost' } as const;

/**
 * A made-up door attestation seed for tests only (64 hex chars, the format parseDoorAttestationKey reads). It signs
 * nothing outside the test suite and must never be used as a real key.
 */
export const TEST_ATTESTATION_SEED_HEX = '3c9e17a2d84b60f5e1c7392ab4d6058f7e21c9b3a65d0f48c2e19b7a3d5f6082';
/** Two more made-up test seeds, for rotation tests (K0 before, K2 after the main test key). */
export const TEST_ATTESTATION_SEED_HEX_K0 = '81d4f02b6ae95c37104b8e2fd6a1c5937e08b4f62d9a1e7c35b04f8a6e2d91c7';
export const TEST_ATTESTATION_SEED_HEX_K2 = 'e62b09f4a17d38c5b90e2f6d4a8c13b75f01e9d2c6a4b83f7d25c09e1b6f4a38';

/** The rows as the server writes them since round 8: each signed over its entryHash with the attestation key. */
export function signRows(rows: DoorVisitLogEntry[], seedHex = TEST_ATTESTATION_SEED_HEX): DoorVisitLogEntry[] {
  const key = parseDoorAttestationKey(seedHex);
  if (!key) throw new Error('bad test seed');
  return rows.map((r) => ({ ...r, serverSig: signDoorAttestation(key.seed, r.entryHash), serverKid: key.kid }));
}

/** A 64-hex nonce, as `issueDoorChallenge` makes (crypto.randomBytes(32)). */
export const nonceFor = (n: number) => n.toString(16).padStart(64, '0');

export function doorRecord(over: Partial<ParcelDoorRecord> = {}): ParcelDoorRecord {
  return {
    id: DOOR_ID,
    blockHeight: HEIGHT,
    parcelTxIndex: 3,
    label: 'Front gate',
    policyOwnerAddress: normalizeAddress(FAKE_OWNER),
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
export function listData(records: ParcelDoorRecord[], knockingAvailable = true): OkData<typeof listPublicDoors> {
  return { enabled: true, knockingAvailable, doors: records.map(toPublicDoor) };
}

/** POST /doors data (createParcelDoor): `{ door: OwnerDoor }`. */
export function createData(record: ParcelDoorRecord): OkData<typeof createParcelDoor> {
  return { door: toOwnerDoor(record) };
}

const ISSUED = '2026-12-17T09:29:30.000Z';
const EXPIRES = '2026-12-17T09:34:30.000Z';

/** POST /challenge data (issueDoorChallenge), with the canonical knock text and the normalized visitor. */
export function challengeData(
  visitorAddress: string,
  record: ParcelDoorRecord = doorRecord(),
  nonce = nonceFor(1),
): OkData<typeof issueDoorChallenge> {
  const visitor = normalizeAddress(visitorAddress);
  return {
    nonce,
    knockMessage: buildKnockMessage({
      blockHeight: record.blockHeight,
      parcelTxIndex: record.parcelTxIndex,
      doorId: record.id,
      visitorAddress: visitor,
      nonce,
      issuedAt: ISSUED,
      expiresAt: EXPIRES,
    }),
    purpose: DOOR_CHALLENGE_PURPOSE,
    doorId: record.id,
    blockHeight: record.blockHeight,
    parcelTxIndex: record.parcelTxIndex,
    visitorAddress: visitor,
    issuedAt: ISSUED,
    expiresAt: EXPIRES,
  };
}

/** A hash-chained visit log for one door; visit `seq` by `who(seq)`, allowed when that is the holder. */
export function visitLog(
  count: number,
  who: (seq: number) => string = (s) => (s % 2 === 1 ? FAKE_OWNER : FAKE_STRANGER),
  record: ParcelDoorRecord = doorRecord(),
): DoorVisitLogEntry[] {
  const out: DoorVisitLogEntry[] = [];
  let prev = DOOR_GENESIS_PREV_HASH;
  for (let seq = 1; seq <= count; seq++) {
    const visitor = normalizeAddress(who(seq));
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
      knockMessage: challengeData(visitor, record, nonceFor(seq)).knockMessage,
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

type LogData = OkData<typeof getDoorVisitLogs>;

/** GET /log data, the way getDoorVisitLogs builds it (both orders, the same chain checks). */
export function logPage(
  all: DoorVisitLogEntry[],
  q: { after: number | null; limit: number; order?: 'asc' | 'desc'; before?: number | null },
  record: ParcelDoorRecord = doorRecord(),
): LogData {
  const sorted = [...all].sort((a, b) => a.seq - b.seq);
  const order = q.order ?? 'asc';
  let logs: DoorVisitLogEntry[];
  let checkFrom: { prevHash: string; seq: number } | undefined | null;
  if (order === 'desc') {
    const before = q.before ?? null;
    const asc = sorted.filter((e) => before === null || e.seq < before).slice(-q.limit);
    logs = asc;
    const lowest = asc[0]?.seq;
    const pred = lowest !== undefined && lowest > 1 ? sorted.find((e) => e.seq === lowest - 1) : undefined;
    checkFrom = lowest === undefined || lowest === 1 ? undefined : pred ? { prevHash: pred.entryHash, seq: lowest } : null;
  } else {
    const after = q.after;
    logs = sorted.filter((e) => after === null || e.seq > after).slice(0, q.limit);
    const pred = after !== null && after > 0 ? sorted.find((e) => e.seq === after) : undefined;
    checkFrom = after !== null && after > 0 ? (pred ? { prevHash: pred.entryHash, seq: after + 1 } : null) : undefined;
  }
  const missingAt = order === 'desc' ? (logs[0]?.seq ?? 1) - 1 : (q.after ?? 0);
  const chain =
    logs.length === 0
      ? ({ ok: true, head: DOOR_GENESIS_PREV_HASH } as const)
      : checkFrom === null
        ? ({ ok: false, brokenAt: missingAt, reason: `missing predecessor row at seq ${missingAt}` } as const)
        : verifyDoorLogChain(logs, checkFrom);
  return {
    enabled: true,
    doorId: record.id,
    blockHeight: record.blockHeight,
    logs: order === 'desc' ? [...logs].reverse() : logs,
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
    visitorSignature: entry.visitorSignature,
    prevHash: entry.prevHash,
    entryHash: entry.entryHash,
    serverSig: entry.serverSig,
    serverKid: entry.serverKid,
    occurredAt: entry.occurredAt,
  };
  if (entry.authMethod === 'denied') throw new Error('openData: a denied visit has no open answer (403 door_denied)');
  return { open: true, authMethod: entry.authMethod, insidePayload: null, receipt };
}

// ── fetch mock ────────────────────────────────────────────────────────────

export type Reply = { status: number; body: unknown; headers?: Record<string, string> } | 'network';
export type Call = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null; signal?: AbortSignal };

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
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    const route = routes.find(
      (r) => r.method === method && (typeof r.path === 'string' ? url.split('?')[0] === r.path : r.path.test(url)),
    );
    if (!route) throw new Error(`unexpected fetch ${method} ${url}`);
    const reply = typeof route.reply === 'function' ? await route.reply(call) : route.reply;
    if (call.signal?.aborted) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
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

function parseQueryInt(raw: string | null, min: number, max: number): number | null | 'bad' {
  if (raw === null || raw === '') return null;
  if (!/^\d+$/.test(raw)) return 'bad';
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : 'bad';
}

/**
 * GET /log as log/route.ts answers it after the flag check: the owner gate
 * (Bearer TOKEN or the real gate-denial body), the same query checks and
 * messages, then logPage. A route that drifts from this fails the parity test.
 */
export function logRouteAnswer(all: DoorVisitLogEntry[], url: string, authorization: string | null): Reply {
  if (authorization !== `Bearer ${TOKEN}`) return fail(GATE_DENIAL.status, GATE_DENIAL.error, GATE_DENIAL.code);
  const q = new URL(url, 'http://localhost').searchParams;
  const after = parseQueryInt(q.get('after'), 0, 2_147_483_647);
  const before = parseQueryInt(q.get('before'), 1, 2_147_483_647);
  const limit = parseQueryInt(q.get('limit'), 1, DOOR_LOG_PAGE_MAX);
  const rawOrder = q.get('order');
  if (rawOrder !== null && rawOrder !== 'asc' && rawOrder !== 'desc') return fail(400, 'order must be asc or desc');
  const order = rawOrder === 'desc' ? 'desc' : 'asc';
  if (after === 'bad') return fail(400, 'after must be a non-negative integer seq');
  if (before === 'bad') return fail(400, 'before must be a positive integer seq');
  if (order === 'desc' && after !== null) return fail(400, 'after is only allowed with order=asc; use before with order=desc');
  if (order === 'asc' && before !== null) return fail(400, 'before is only allowed with order=desc');
  if (limit === 'bad') return fail(400, `limit must be an integer from 1 to ${DOOR_LOG_PAGE_MAX}`);
  return ok(logPage(all, { after, before, limit: limit ?? 100, order }));
}

/** A fetch-mock route for GET /log built on logRouteAnswer. */
export function logRoute(all: () => DoorVisitLogEntry[]) {
  return (c: Call): Reply => {
    const auth = Object.entries(c.headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1] ?? null;
    return logRouteAnswer(all(), c.url, auth);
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
