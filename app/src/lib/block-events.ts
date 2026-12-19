/**
 * The Living Block event spine, server side: `emitBlockEvent()` and the reads
 * behind `GET /api/v1/blocks/<h>/events`.
 *
 * SAFE BEFORE THE MIGRATION. Two switches keep this inert until production is
 * ready, and both fail toward "do nothing":
 *   - `BG_EVENTS_ENABLED` must be exactly `true` or `1` (default off);
 *   - if the `BlockEvent` table is missing (migration not applied yet), the
 *     first query that says so flips a process-wide flag for TABLE_RECHECK_MS,
 *     emitters no-op and reads answer `{ enabled: false, events: [] }`.
 * An emitter never throws into its route: the write it describes has already
 * committed, and losing the event is better than failing the request.
 *
 * ORDERING: `seq` and `prev` are computed inside one interactive transaction
 * that first takes `pg_advisory_xact_lock(EVENT_LOCK_NS, block)`. Every emit for
 * a block therefore runs one at a time and reads the committed head under the
 * lock, so `seq` is gap-free and `prev` is always the true previous hash. The
 * lock is per block (other blocks never wait) and released at commit/rollback.
 * `@@unique([block, seq])` is the backstop if anything ever bypasses the lock.
 *
 * Failure mode (documented in BUILD-REPORT-bg90): a slow or failed emit (lock
 * wait beyond the 5 s transaction budget, DB error) rolls back the event only.
 * The route's own write stands and the chain simply has no event for it: the
 * chain stays valid (no gap, no fork) and the miss is logged
 * `[block-events] emit failed`. An outbox that retries is a later wave.
 *
 * Every lost event is also counted in-process (`eventStats()`, served by
 * `GET /api/v1/health/events`): per instance, since that process started.
 *
 * POST-QUANTUM SIGNATURE (optional, `BG_EVENT_PQ_SIGNING_KEY`). When set, each
 * event also gets an ML-DSA-65 signature over its body and its Ed25519
 * attestation, made inside the same transaction before anything is written and
 * stored in `BlockEventPqSig` in that transaction; it is never made on read.
 * A set but unusable key, or a missing key after `BG_EVENT_PQ_REQUIRED_FROM`,
 * publishes nothing (an Ed25519-only event is never the fallback): each such
 * emit is a counted loss, logged with `console.error`, and the health route
 * shows the reason. Unset, nothing here touches the new table on write.
 */

import prisma from '@/lib/prisma';
import { getBrainState, getContentScanner, buildSoulDocument } from '@/lib/brain';
import {
  BG_EVENT_FORMAT,
  EVENT_MAX_BYTES,
  GENESIS_PREV,
  eventHash,
  flatParams,
  parseSystemKey,
  sha256Tagged,
  signEd25519,
  summaryFor,
  systemProofMessage,
  walletMessageBindsEvent,
  ulid,
  type BlockEventKind,
  type EventActor,
  type EventProof,
  type EventSigner,
  type PublicBlockEvent,
  type SummaryFacts,
  type SystemKey,
  isCanonicalInstant,
  signEventPq,
  verifyEventPq,
  type PqSignature,
  type PublishedPqOptions,
} from '@/lib/block-event-core';
import { decodePqSignature, encodeBase64, parsePqKey, type PqKeyPair, type PqKeyState } from '@/lib/pq-sig';
import { RETIRED_PQ_KEYS } from '@/lib/bg-event-retired-keys';
import { stableStringify } from '@/lib/action-message';

/** Namespace for the per-block advisory lock (first int4 key): "BGEV". */
export const EVENT_LOCK_NS = 0x42474556;
const TX_BUDGET_MS = 5_000;
const TABLE_RECHECK_MS = 60_000;
export const EVENTS_PAGE_MAX = 200;

// ── Switches ─────────────────────────────────────────────────────────────

export function eventsEnabled(): boolean {
  const v = process.env.BG_EVENTS_ENABLED;
  return v === 'true' || v === '1';
}

let tableMissingUntil = 0;

/** Prisma P2021 / Postgres 42P01: the table does not exist (migration not applied). */
export function isTableMissingError(err: unknown): boolean {
  const e = err as { code?: string; meta?: { code?: string }; message?: string } | null;
  if (!e) return false;
  if (e.code === 'P2021' || e.code === '42P01' || e.meta?.code === '42P01') return true;
  return typeof e.message === 'string' && /relation "?(public\.)?"?BlockEvent"? does not exist/i.test(e.message);
}

function noteTableMissing(): void {
  tableMissingUntil = Date.now() + TABLE_RECHECK_MS;
}

function tableKnownMissing(): boolean {
  return Date.now() < tableMissingUntil;
}

/** Flag on and the table not known to be missing: a read may try the store. */
export function eventsReadable(): boolean {
  return eventsEnabled() && !tableKnownMissing();
}

/** For readers outside this module: a query said the table is missing. */
export function noteEventsTableMissing(): void {
  noteTableMissing();
}

// ── Loss counter ─────────────────────────────────────────────────────────

/**
 * What this process has emitted and lost since it started. In-process on
 * purpose (no table, no write on the hot path): on serverless every instance
 * keeps its own counts, and a cold start begins at zero.
 *
 * `lost` counts every event an enabled emitter should have stored and did
 * not: a failed or timed-out transaction (also logged, one `console.warn`
 * each), the emit that found the table missing, and every emit skipped while
 * that table-missing back-off lasts. A dedupe skip is not a loss.
 */
interface EventCounters {
  emitted: number;
  lost: number;
  lastLossAt: number | null;
  lastLossKind: string | null;
  lastLossBlock: number | null;
}

const PROCESS_STARTED_AT = Date.now();
let counters: EventCounters = { emitted: 0, lost: 0, lastLossAt: null, lastLossKind: null, lastLossBlock: null };

/** Post-quantum signing failures (each is also a counted loss above). */
let pqFailures: { count: number; lastAt: number | null; lastReason: string | null } = { count: 0, lastAt: null, lastReason: null };

function notePqFailure(reason: string): void {
  pqFailures = { count: pqFailures.count + 1, lastAt: Date.now(), lastReason: reason };
}

function noteLoss(block: number, kind: string): void {
  counters.lost += 1;
  counters.lastLossAt = Date.now();
  counters.lastLossKind = kind;
  counters.lastLossBlock = block;
}

export interface EventStats {
  enabled: boolean;
  emitted: number;
  lost: number;
  lastLossAt: string | null;
  lastLossKind: string | null;
  lastLossBlock: number | null;
  /** End of the current table-missing back-off, or null when none is active. */
  backoffUntil: string | null;
  /** When this process started counting. */
  since: string;
}

export function eventStats(now: number = Date.now()): EventStats {
  return {
    enabled: eventsEnabled(),
    emitted: counters.emitted,
    lost: counters.lost,
    lastLossAt: counters.lastLossAt === null ? null : new Date(counters.lastLossAt).toISOString(),
    lastLossKind: counters.lastLossKind,
    lastLossBlock: counters.lastLossBlock,
    backoffUntil: now < tableMissingUntil ? new Date(tableMissingUntil).toISOString() : null,
    since: new Date(PROCESS_STARTED_AT).toISOString(),
  };
}

/** Tests only. */
export function __resetBlockEventsState(): void {
  tableMissingUntil = 0;
  cachedKeyRaw = undefined;
  cachedKey = null;
  cachedPqId = null;
  cachedPq = { state: 'absent' };
  pqFailures = { count: 0, lastAt: null, lastReason: null };
  counters = { emitted: 0, lost: 0, lastLossAt: null, lastLossKind: null, lastLossBlock: null };
}

let cachedKeyRaw: string | undefined;
let cachedKey: SystemKey | null = null;

/** The system signing key from `BG_EVENT_SIGNING_KEY`, or null (then no event is published). */
export function systemKey(): SystemKey | null {
  const raw = process.env.BG_EVENT_SIGNING_KEY;
  if (raw !== cachedKeyRaw) {
    cachedKeyRaw = raw;
    cachedKey = parseSystemKey(raw);
    if (raw && !cachedKey) console.warn('[block-events] BG_EVENT_SIGNING_KEY is set but is not a 32-byte ed25519 seed; no events are published');
  }
  return cachedKey;
}

// ── Post-quantum signing configuration ──────────────────────────────────────────────

let cachedPqId: string | null = null;
let cachedPq: PqKeyState = { state: 'absent' };

const blank = (v: string | undefined) => v === undefined || v.trim() === '';

/** Either post-quantum variable is set (to anything): the feature is no longer simply off. */
export function pqConfigured(): boolean {
  return !blank(process.env.BG_EVENT_PQ_SIGNING_KEY) || !blank(process.env.BG_EVENT_PQ_REQUIRED_FROM);
}

/** `BG_EVENT_PQ_SIGNING_KEY` parsed against the Ed25519 seed, cached per raw value of both. */
function pqKeyState(): PqKeyState {
  const raw = process.env.BG_EVENT_PQ_SIGNING_KEY;
  const edRaw = process.env.BG_EVENT_SIGNING_KEY;
  const id = `${raw ?? ''}\u0000${edRaw ?? ''}`;
  if (id !== cachedPqId) {
    cachedPqId = id;
    cachedPq = parsePqKey(raw, systemKey()?.seed ?? null);
  }
  return cachedPq;
}

export type PqSigning =
  | { mode: 'off'; requiredFrom: string | null }
  | { mode: 'on'; key: PqKeyPair; requiredFrom: string | null }
  | { mode: 'error'; reason: string; requiredFrom: string | null };

/**
 * What an emit must do about the post-quantum signature right now. `error`
 * means: publish nothing. Reasons name the variable, never its value.
 */
export function pqSigning(now: number = Date.now()): PqSigning {
  const reqRaw = process.env.BG_EVENT_PQ_REQUIRED_FROM;
  let requiredFrom: string | null = null;
  if (!blank(reqRaw)) {
    const v = (reqRaw as string).trim();
    if (!isCanonicalInstant(v)) {
      return { mode: 'error', reason: 'BG_EVENT_PQ_REQUIRED_FROM is not an ISO-8601 UTC instant like 2027-06-01T00:00:00.000Z', requiredFrom: null };
    }
    requiredFrom = v;
  }
  const st = pqKeyState();
  if (st.state === 'ready') return { mode: 'on', key: st.key, requiredFrom };
  if (st.state === 'invalid') return { mode: 'error', reason: `BG_EVENT_PQ_SIGNING_KEY is set but unusable: ${st.reason}`, requiredFrom };
  if (requiredFrom !== null && now >= Date.parse(requiredFrom)) {
    return { mode: 'error', reason: 'BG_EVENT_PQ_SIGNING_KEY is not set and BG_EVENT_PQ_REQUIRED_FROM has passed', requiredFrom };
  }
  return { mode: 'off', requiredFrom };
}

/**
 * The post-quantum part of the keys file, or undefined when there is nothing
 * to publish (then the file is exactly what it was before ML-DSA-65). Retired
 * post-quantum keys stay listed even after the variable is unset.
 */
export function pqPublishOptions(): PublishedPqOptions | undefined {
  if (!pqConfigured() && RETIRED_PQ_KEYS.length === 0) return undefined;
  // The key and the cutover are read independently: a typo in
  // BG_EVENT_PQ_REQUIRED_FROM must not take a valid live key off the file
  // (that would orphan every proof it already signed). Public half only.
  const st = pqKeyState();
  const reqRaw = (process.env.BG_EVENT_PQ_REQUIRED_FROM ?? '').trim();
  return {
    key: st.state === 'ready' ? { kid: st.key.kid, publicKey: Uint8Array.from(st.key.publicKey) } : null,
    retired: RETIRED_PQ_KEYS,
    requiredFrom: isCanonicalInstant(reqRaw) ? reqRaw : null,
  };
}

/**
 * Proof reads look in BlockEventPqSig only once post-quantum signing has ever
 * been configured here (a variable set, or a retired ML-DSA-65 key listed).
 * Before that no event can have a row, and the table may not exist yet.
 */
function pqEverConfigured(): boolean {
  return pqConfigured() || RETIRED_PQ_KEYS.length > 0;
}

/** For the health route: null while neither variable is set. Carries no key material. */
export function pqStatus(): null | {
  signing: 'on' | 'off' | 'error';
  kid: string | null;
  requiredFrom: string | null;
  error: string | null;
  failures: number;
  lastFailureAt: string | null;
  lastFailure: string | null;
} {
  if (!pqConfigured()) return null;
  const s = pqSigning();
  return {
    signing: s.mode,
    kid: s.mode === 'on' ? s.key.kid : null,
    requiredFrom: s.requiredFrom,
    error: s.mode === 'error' ? s.reason : null,
    failures: pqFailures.count,
    lastFailureAt: pqFailures.lastAt === null ? null : new Date(pqFailures.lastAt).toISOString(),
    lastFailure: pqFailures.lastReason,
  };
}

/** Prisma P2021 / Postgres 42P01 for the post-quantum signature table. */
function isPqTableMissingError(err: unknown): boolean {
  const e = err as { code?: string; meta?: { code?: string; table?: string }; message?: string } | null;
  if (!e) return false;
  const names = (typeof e.message === 'string' && e.message.includes('BlockEventPqSig')) ||
    (typeof e.meta?.table === 'string' && e.meta.table.includes('BlockEventPqSig'));
  return names && (e.code === 'P2021' || e.code === '42P01' || e.meta?.code === '42P01' || /does not exist/i.test(e.message ?? ''));
}

// ── Privacy (spec §5.6) ──────────────────────────────────────────────────

/**
 * The only keys a payload may carry. Everything else is dropped before it is
 * hashed or stored, so a route that spreads a request body cannot leak chat
 * text, guardian memory, keys, visitor wallets or IPs into a public event.
 */
const PAYLOAD_KEYS = new Set([
  'objectId', 'objectIds', 'objectType', 'name', 'op', 'counts', 'via',
  'inscriptionId', 'holder',
  'guardianId', 'from', 'to',
  'experienceId', 'experienceType',
  // world.* (bg-world/1): validated by lib/world/validate before they get here.
  'theme', 'placementId', 'parcel', 'asset', 'x_m', 'y_m', 'rot_deg', 'scale', 'params',
]);
const MAX_STR = 120;

export function publicPayload(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (!PAYLOAD_KEYS.has(k) || v === undefined || v === null) continue;
    if (k === 'params') {
      // A placement's params: kept whole when in shape, left out otherwise.
      const p = flatParams(v);
      if (p) out[k] = p;
      continue;
    }
    if (typeof v === 'string') out[k] = v.slice(0, MAX_STR);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string').slice(0, 20).map((x) => (x as string).slice(0, 64));
    else if (typeof v === 'object') {
      const counts: Record<string, number> = {};
      for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) {
        if (typeof cv === 'number' && Number.isFinite(cv) && /^[a-z]{1,16}$/.test(ck)) counts[ck] = cv;
      }
      out[k] = counts;
    }
  }
  return out;
}

/**
 * A user-supplied name goes through the existing content judge (the Nexus
 * Brain's deterministic scanner, no network) before it reaches a summary. A
 * flagged name, or a judge failure, is replaced by the template's generic noun.
 */
export async function judgedName(name: unknown, block: number, author: string | null): Promise<string | null> {
  if (typeof name !== 'string') return null;
  const clean = name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 60);
  if (!clean) return null;
  try {
    const soul = getBrainState()?.soul ?? buildSoulDocument();
    const res = await getContentScanner().analyze(
      { contentType: 'world_object', contentId: 'event-name', text: clean, authorAddress: author ?? '', blockHeight: block, createdAt: new Date() },
      soul,
    );
    return res.violated ? null : clean;
  } catch {
    return null;
  }
}

// ── Emit ─────────────────────────────────────────────────────────────────

export interface WalletProof {
  scheme: 'bip322';
  address: string;
  message: string;
  signature: string;
}

export interface EmitInput {
  block: number;
  kind: BlockEventKind;
  actor: EventActor;
  /** Public facts only; filtered through `publicPayload`. */
  payload?: Record<string, unknown>;
  /** Facts for the summary template. Names must already be judged (see `judgedName`). */
  summary?: SummaryFacts;
  /** The wallet signature that authorized the action, when there was one. */
  walletProof?: WalletProof | null;
  /**
   * Skip the emit when the newest event of the same kind on this block is
   * younger than `withinMs` and carries the same values for `samePayload`
   * (e.g. a deed re-verified by the same holder). Checked twice: first by one
   * plain read with no lock and no transaction, so the common "already
   * recorded" case never queues behind the block's real writes; then again
   * under the block lock, so two concurrent verifies cannot both pass it.
   */
  dedupe?: { withinMs: number; samePayload: string[] };
}

export interface StoredBlockEvent {
  id: string;
  block: number;
  seq: number;
  kind: string;
  actorType: string;
  actorId: string | null;
  actorHandle: string | null;
  signerScheme: string;
  signerAddress: string | null;
  summary: string;
  payload: unknown;
  payloadHash: string;
  prev: string;
  hash: string;
  ts: Date;
  proofMessage: string;
  proofSignature: string | null;
  attestation: string | null;
  attestationKid: string | null;
}

/** The slice of a Prisma client the emitter uses (tests pass a stand-in). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/**
 * The `dedupe` rule as one read on `model` (the client's or the transaction's
 * `blockEvent`): the newest event of this kind inside the window. Bounded by
 * `ts` and ordered by `ts` so Postgres answers it from the `(block, ts)` index,
 * reading at most the window's rows (ordered by `seq` the planner walks the
 * block's whole history backwards when nothing is in the window). `ts` is set
 * under the block lock in `seq` order, so "newest by ts" is the newest event
 * (a same-millisecond tie of two same-kind events is harmless here, and a
 * `seq` tie-break would cost an extra sort over the whole window).
 */
async function isDuplicate(model: Db, input: EmitInput, payload: Record<string, unknown>): Promise<boolean> {
  const dedupe = input.dedupe;
  if (!dedupe) return false;
  const now = Date.now();
  const last = await model.findFirst({
    where: { block: input.block, kind: input.kind, ts: { gte: new Date(now - dedupe.withinMs) } },
    orderBy: { ts: 'desc' },
    select: { ts: true, payload: true },
  });
  const lastPayload = (last?.payload ?? {}) as Record<string, unknown>;
  return (
    !!last &&
    now - new Date(last.ts).getTime() < dedupe.withinMs &&
    dedupe.samePayload.every((k) => lastPayload[k] === payload[k])
  );
}

/**
 * Append one event to `input.block`'s chain. Call it AFTER the action's own
 * write has committed, and await it (a serverless function may freeze once the
 * response is sent). Returns the stored row, or null when disabled, when the
 * table is missing, when `dedupe` skipped it, or on any failure — never throws.
 */
export async function emitBlockEvent(input: EmitInput, db: Db = prisma): Promise<StoredBlockEvent | null> {
  if (!eventsEnabled()) return null;
  if (tableKnownMissing()) {
    noteLoss(input.block, input.kind);
    return null;
  }
  try {
    if (!Number.isInteger(input.block) || input.block < 0) return null;

    const payload = publicPayload(input.payload ?? {});
    // Unlocked pre-check: no transaction, no advisory lock. Only when it finds
    // nothing does the emit queue for the lock, where the same rule runs again.
    if (input.dedupe && (await isDuplicate(db.blockEvent, input, payload))) return null;
    const summary = summaryFor(input.kind, input.summary);
    const key = systemKey();
    // An event is only verifiable under a system attestation over its full
    // hash, so without a key nothing is published (a proof that can never
    // verify is worse than no proof).
    if (!key) {
      noteLoss(input.block, input.kind);
      return null;
    }
    // A post-quantum key that is set but unusable (or missing after the
    // cutover) publishes nothing: never an Ed25519-only event instead.
    const pq = pqSigning();
    if (pq.mode === 'error') {
      noteLoss(input.block, input.kind);
      notePqFailure(pq.reason);
      console.error('[block-events] post-quantum signing unavailable; event not published', {
        block: input.block,
        kind: input.kind,
        reason: pq.reason,
        lost: counters.lost,
      });
      return null;
    }

    let signer: EventSigner;
    let proofMessage: string;
    let proofSignature: string | null;
    // A wallet proof is published only when its message is an action message
    // naming this block and an action of this kind's family; otherwise (e.g. a
    // challenge text, which names no block) the event is system-signed.
    if (input.walletProof && walletMessageBindsEvent(input.walletProof.message, input.block, input.kind)) {
      signer = { scheme: 'bip322', address: input.walletProof.address };
      proofMessage = input.walletProof.message;
      proofSignature = input.walletProof.signature;
    } else {
      proofMessage = systemProofMessage(input.block, input.kind, payload);
      signer = { scheme: 'ed25519', address: key.kid };
      proofSignature = signEd25519(key.seed, proofMessage);
    }
    const payloadHash = sha256Tagged(proofMessage);
    const actor: EventActor = {
      type: input.actor.type,
      id: input.actor.id ? input.actor.id.slice(0, 100) : null,
      handle: input.actor.handle ? input.actor.handle.slice(0, 60) : null,
    };

    const row = await db.$transaction(
      async (tx: Db) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${EVENT_LOCK_NS}::int4, ${input.block}::int4)`;
        if (input.dedupe && (await isDuplicate(tx.blockEvent, input, payload))) return null;
        const head = await tx.blockEvent.findFirst({
          where: { block: input.block },
          orderBy: { seq: 'desc' },
          select: { seq: true, hash: true },
        });
        const seq = head ? head.seq + 1 : 1;
        const prev = head ? head.hash : GENESIS_PREV;
        const ts = new Date();
        // The config was read before the lock; the event's time is only known
        // now. An emit that crosses the cutover without a key must not commit
        // an event every verifier would refuse.
        if (pq.mode !== 'on' && pq.requiredFrom !== null && ts.getTime() >= Date.parse(pq.requiredFrom)) {
          throw new Error('post-quantum signature required from the cutover and no key is set');
        }
        const id = ulid(ts.getTime());
        const hashed = { id, block: input.block, seq, kind: input.kind, actor, signer, summary, payloadHash, prev, ts: ts.toISOString() };
        const hash = eventHash(hashed);
        const body = toPublic({ ...hashed, hash });
        if (new TextEncoder().encode(stableStringify(body)).length > EVENT_MAX_BYTES) {
          throw new Error('event exceeds 2 KB');
        }
        // Both signatures exist before anything is written; any failure throws
        // and rolls the whole transaction back (no row, no half-signed event).
        const attestation = signEd25519(key.seed, hash);
        let pqSig: PqSignature | null = null;
        if (pq.mode === 'on') {
          const att = { kid: key.kid, signature: attestation };
          try {
            pqSig = signEventPq(pq.key, hashed, att);
          } catch (e) {
            // The library's message names sizes, never key bytes; keep only the error class.
            throw new Error(`post-quantum signing failed (${e instanceof Error ? e.name : 'unknown'})`);
          }
          if (!verifyEventPq(pq.key.publicKey, hashed, att, pqSig)) throw new Error('post-quantum signature failed its own check');
        }
        const created = await tx.blockEvent.create({
          data: {
            id,
            block: input.block,
            seq,
            kind: input.kind,
            actorType: actor.type,
            actorId: actor.id,
            actorHandle: actor.handle,
            signerScheme: signer.scheme,
            signerAddress: signer.address,
            summary,
            payload,
            payloadHash,
            prev,
            hash,
            ts,
            proofMessage,
            proofSignature,
            attestation,
            attestationKid: key.kid,
          },
        });
        if (pqSig) {
          await tx.blockEventPqSig.create({
            data: { eventId: id, alg: pqSig.alg, kid: pqSig.kid, sig: Buffer.from(decodePqSignature(pqSig.sig) as Uint8Array) },
          });
        }
        return created;
      },
      { maxWait: TX_BUDGET_MS, timeout: TX_BUDGET_MS },
    );
    if (row) counters.emitted += 1;
    return (row ?? null) as StoredBlockEvent | null;
  } catch (err) {
    noteLoss(input.block, input.kind);
    if (isPqTableMissingError(err)) {
      // Not the events table: no back-off for every event, but loud.
      notePqFailure('BlockEventPqSig table is missing (migration not applied)');
      console.error('[block-events] post-quantum signature table missing; event not published', { block: input.block, kind: input.kind, lost: counters.lost });
      return null;
    }
    if (err instanceof Error && err.message.startsWith('post-quantum')) notePqFailure(err.message);
    if (isTableMissingError(err)) {
      noteTableMissing();
      return null;
    }
    console.warn('[block-events] emit failed', {
      block: input.block,
      kind: input.kind,
      err: err instanceof Error ? err.message : String(err),
      lost: counters.lost,
    });
    return null;
  }
}

// ── Read ─────────────────────────────────────────────────────────────────

function toPublic(e: {
  id: string; block: number; seq: number; kind: string; actor: EventActor; signer: EventSigner;
  summary: string; payloadHash: string; prev: string; ts: string; hash: string;
}): PublicBlockEvent {
  return {
    format: BG_EVENT_FORMAT,
    id: e.id,
    block: e.block,
    seq: e.seq,
    kind: e.kind,
    actor: e.actor,
    signer: e.signer,
    summary: e.summary,
    payloadHash: e.payloadHash,
    proof: { url: `/api/v1/blocks/${e.block}/events/${e.id}/proof` },
    prev: e.prev,
    hash: e.hash,
    ts: e.ts,
  };
}

export function publicEvent(r: StoredBlockEvent): PublicBlockEvent {
  return toPublic({
    id: r.id,
    block: r.block,
    seq: r.seq,
    kind: r.kind,
    actor: { type: r.actorType as EventActor['type'], id: r.actorId, handle: r.actorHandle },
    signer: { scheme: r.signerScheme as EventSigner['scheme'], address: r.signerAddress },
    summary: r.summary,
    payloadHash: r.payloadHash,
    prev: r.prev,
    ts: new Date(r.ts).toISOString(),
    hash: r.hash,
  });
}

export type EventsPage =
  | { format: typeof BG_EVENT_FORMAT; enabled: false; events: [] }
  | { format: typeof BG_EVENT_FORMAT; enabled: true; block: number; events: PublicBlockEvent[]; lastSeq: number; hasMore: boolean };

const DISABLED: EventsPage = { format: BG_EVENT_FORMAT, enabled: false, events: [] };

/**
 * One page of a block's events in ascending `seq`.
 *   after given  → events with seq > after (gap-fill / catch-up), up to `limit`.
 *   after absent → the newest `limit` events (server render, first load).
 */
export async function listBlockEvents(
  block: number,
  opts: { after?: number | null; limit?: number } = {},
  db: Db = prisma,
): Promise<EventsPage> {
  if (!eventsEnabled() || tableKnownMissing()) return DISABLED;
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), EVENTS_PAGE_MAX);
  try {
    let rows: StoredBlockEvent[];
    let hasMore = false;
    if (opts.after != null) {
      rows = await db.blockEvent.findMany({
        where: { block, seq: { gt: opts.after } },
        orderBy: { seq: 'asc' },
        take: limit + 1,
      });
      hasMore = rows.length > limit;
      rows = rows.slice(0, limit);
    } else {
      rows = await db.blockEvent.findMany({ where: { block }, orderBy: { seq: 'desc' }, take: limit });
      rows.reverse();
      hasMore = false;
    }
    const head = await db.blockEvent.findFirst({ where: { block }, orderBy: { seq: 'desc' }, select: { seq: true } });
    return {
      format: BG_EVENT_FORMAT,
      enabled: true,
      block,
      events: rows.map(publicEvent),
      lastSeq: head?.seq ?? 0,
      hasMore,
    };
  } catch (err) {
    if (isTableMissingError(err)) {
      noteTableMissing();
      return DISABLED;
    }
    throw err;
  }
}

/** The proof for one event, or null when it does not exist on this block. */
export async function getEventProof(block: number, id: string, db: Db = prisma): Promise<EventProof | null | 'disabled'> {
  if (!eventsEnabled() || tableKnownMissing()) return 'disabled';
  try {
    const r: StoredBlockEvent | null = await db.blockEvent.findUnique({ where: { id } });
    if (!r || r.block !== block) return null;
    const proof: EventProof = {
      format: BG_EVENT_FORMAT,
      event: publicEvent(r),
      scheme: r.signerScheme as EventProof['scheme'],
      address: r.signerAddress,
      message: r.proofMessage,
      signature: r.proofSignature,
      payloadHash: r.payloadHash,
      attestation: r.attestation && r.attestationKid ? { kid: r.attestationKid, signature: r.attestation } : null,
    };
    const pqSig = await storedPqSig(db, r.id);
    if (pqSig) proof.pqSig = pqSig;
    return proof;
  } catch (err) {
    // The signature table missing while post-quantum is configured: a 503 for
    // this proof, not the events-table back-off for everything.
    if (isPqTableMissingError(err)) throw err;
    if (isTableMissingError(err)) {
      noteTableMissing();
      return 'disabled';
    }
    throw err;
  }
}

/**
 * The stored post-quantum signature of one event, exactly as written at
 * emission (never made here). null when the event has none, when the table
 * does not exist yet (migration not applied: then no event can have one), or
 * when the client has no such model. Any other read error throws, so a
 * transient failure is a 503 and never an immutable proof without `pqSig`.
 */
async function storedPqSig(db: Db, eventId: string): Promise<PqSignature | null> {
  if (!pqEverConfigured()) return null;
  // From here on a missing model or table is an error (a 503), never a proof
  // quietly served without its signature.
  const model = db?.blockEventPqSig;
  if (!model) throw new Error('post-quantum signature store unavailable (client has no BlockEventPqSig model)');
  const row: { alg: string; kid: string; sig: Uint8Array } | null = await model.findUnique({ where: { eventId } });
  if (!row) return null;
  return { alg: row.alg as PqSignature['alg'], kid: row.kid, sig: encodeBase64(Uint8Array.from(row.sig)) };
}

// ── Emitter helpers used by the routes ───────────────────────────────────

/** Guardian live state for `guardian.status` (spec §5.4: only on a change). */
export type GuardianLiveState = 'idle' | 'resting' | 'offline';

/** A self-hosted guardian with no heartbeat for this long reads as offline. */
export const GUARDIAN_OFFLINE_AFTER_MS = 10 * 60 * 1000;

export function guardianLiveState(
  g: { status?: string | null; selfHosted?: boolean | null; lastHeartbeat?: Date | string | null },
  now: number = Date.now(),
): GuardianLiveState {
  const status = g.status ?? 'active';
  if (status === 'paused') return 'resting';
  if (status !== 'active') return 'offline';
  if (!g.selfHosted) return 'idle';
  const last = g.lastHeartbeat ? new Date(g.lastHeartbeat).getTime() : 0;
  return last && now - last < GUARDIAN_OFFLINE_AFTER_MS ? 'idle' : 'offline';
}

/** Emit `guardian.status` iff the live state changed. Returns the event or null. */
export async function emitGuardianStatusIfChanged(
  guardian: { id: string; blockHeight: number; name?: string | null; ownerAddress?: string | null },
  before: GuardianLiveState,
  after: GuardianLiveState,
  walletProof?: WalletProof | null,
  db: Db = prisma,
): Promise<StoredBlockEvent | null> {
  if (before === after) return null;
  const name = await judgedName(guardian.name, guardian.blockHeight, guardian.ownerAddress ?? null);
  return emitBlockEvent(
    {
      block: guardian.blockHeight,
      kind: 'guardian.status',
      actor: { type: 'guardian', id: guardian.id, handle: name },
      payload: { guardianId: guardian.id, from: before, to: after },
      summary: { guardianName: name, status: after },
      walletProof: walletProof ?? null,
    },
    db,
  );
}
