/**
 * Non-blocking deed lookup for PUBLIC, READ-ONLY page rendering.
 *
 * The ord client self-throttles to ~1 request/sec process-wide. That is correct
 * for the sync jobs it was built for, but it sits in the render path of
 * `/block/[height]`, and ownership is cached per *inscription*. A crawler
 * sweeping distinct blocks therefore misses the cache on every hit and
 * serialises: the 50th block in a sweep waits ~55s behind the throttle, and the
 * whole site's ord budget is consumed by a bot.
 *
 * So the public render path never awaits the throttled call. It answers from a
 * cache if a recent answer exists, and otherwise renders immediately with "not
 * confirmed" while a background warm fills the cache for the next request. The
 * page already distinguishes "confirmed holder" from "not confirmed right now",
 * so this degrades into an existing, honest state rather than a new lie.
 *
 * The cache here is deliberately local rather than a peek into
 * `ownership-sync`'s: this is a rendering concern, and the auth/write paths own
 * their own cache semantics. Nothing in this file is authoritative — callers on
 * a write or authorization path must use `verifyBlockOwnership` and await it.
 *
 * Background warms go through the shared 'display' freshness tier (see
 * lib/onchain/owner-freshness.ts), so a warm here also serves display reads
 * elsewhere and concurrent warms for one inscription coalesce into one query.
 * The 'auth' tier is untouched: nothing rendered from this module may gate a
 * mutation.
 */

import { getInscriptionOwner } from '@/lib/ownership-sync';
import { getOwnerAvailability, onInscriptionOwnerInvalidated, peekAgreedHolder } from '@/lib/onchain/owner-freshness';

const TTL_MS = 5 * 60 * 1000;

/**
 * Shorter lifetime for a cached `null` (no confirmed holder): lets a brief
 * outage or cut-off warm recover on a later load instead of holding a miss for
 * 5 minutes. A cached `null` still never reads as a match (the page is never
 * greener than the API), and during a real outage each retry fails again so
 * `unavailableSince` stays pinned.
 */
const NEGATIVE_TTL_MS = 30 * 1000;

/**
 * Entry ceiling. A crawler walking every claimed block would otherwise grow this
 * map without bound; at the cap the oldest entries are dropped, which costs a
 * re-warm and nothing else.
 */
const MAX_ENTRIES = 5_000;

/**
 * Ceiling on background warms awaiting the ~1/sec throttle. Without it a burst
 * queues thousands of fetches that drain slower than they arrive, so the queue
 * outlives the burst and warms blocks nobody is looking at any more. Warms
 * beyond the cap are dropped; the next request for that block re-schedules one.
 */
const MAX_PENDING_WARMS = 16;

/** `satpoint`: the output the sources agreed the inscription sits on, kept only beside the same holder. */
type Entry = { address: string | null; ts: number; satpoint?: string | null };

const cache = new Map<string, Entry>();
const inFlight = new Set<string>();

// An invalidated observation (a processed transfer in this server instance) drops the rendered holder too.
if (typeof onInscriptionOwnerInvalidated === 'function') {
  onInscriptionOwnerInvalidated('publicOwnerLookup.renderCache', (id) => {
    cache.delete(id);
  });
}

/**
 * When the check behind `address` was made: the time of the observation it
 * came from (owner-freshness, memory only), which can be up to the display
 * cache's age older than now. Falls back to now only when no observation of
 * that holder is on record (another source answered).
 */
export function observedAtFor(inscriptionId: string, address: string | null, now: number): number {
  if (address === null || typeof getOwnerAvailability !== 'function') return now;
  try {
    const a = getOwnerAvailability(inscriptionId);
    const at = a.checkedAt ? Date.parse(a.checkedAt) : NaN;
    return a.chain === 'ok' && a.lastVerifiedOwner === address && Number.isFinite(at) && at <= now ? at : now;
  } catch {
    return now;
  }
}

/** Test seam — resets module state between cases. */
export function __resetPublicOwnerLookup(): void {
  cache.clear();
  inFlight.clear();
}

/** Test/diagnostic seam. */
export function __publicOwnerLookupStats() {
  return { cached: cache.size, pending: inFlight.size };
}

function readFresh(inscriptionId: string, now: number): Entry | undefined {
  const hit = cache.get(inscriptionId);
  if (!hit) return undefined;
  const ttl = hit.address === null ? NEGATIVE_TTL_MS : TTL_MS;
  if (now - hit.ts >= ttl) {
    cache.delete(inscriptionId);
    return undefined;
  }
  return hit;
}

/**
 * The output behind `address`, from the check that just named it (memory only).
 * Null when that check's holder is not `address` (a newer check landed in
 * between), so an output is never shown beside a holder it does not belong to.
 */
export function agreedSatpoint(inscriptionId: string, address: string): string | null {
  try {
    const agreed = typeof peekAgreedHolder === 'function' ? peekAgreedHolder(inscriptionId) : null;
    return agreed && agreed.address === address ? agreed.satpoint : null;
  } catch {
    return null;
  }
}

function store(inscriptionId: string, address: string | null, now: number, satpoint: string | null = null): void {
  if (cache.size >= MAX_ENTRIES && !cache.has(inscriptionId)) {
    // Map preserves insertion order, so the first key is the oldest write.
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(inscriptionId, { address, ts: now, satpoint: address !== null ? satpoint : null });
}

/**
 * Keep the serverless function alive until a background warm lands.
 * `next/server` is loaded lazily: this module is also reached from server
 * components and non-request code, where importing it eagerly is not wanted.
 */
function keepAlive(work: Promise<unknown>): void {
  import('next/server')
    .then(({ after }) => after(() => work.then(() => undefined)))
    .catch(() => {
      // Outside a request (tests, scripts): the promise simply runs on.
    });
}

/**
 * Fill the cache for a later request. Never awaited by `lookupOwnerForRender`
 * (no network call in the render path) and never throws: a failed warm just
 * leaves the entry cold. Registers the work with `after()` so a serverless
 * instance is not frozen before the warm lands.
 */
function scheduleWarm(inscriptionId: string): void {
  if (inFlight.has(inscriptionId)) return;
  if (inFlight.size >= MAX_PENDING_WARMS) return;

  inFlight.add(inscriptionId);
  const work = (async () => {
    try {
      const address = await getInscriptionOwner(inscriptionId, 'display');
      // Dated by the check itself, not by this write: a display read may serve an observation minutes old.
      store(
        inscriptionId,
        address,
        observedAtFor(inscriptionId, address, Date.now()),
        address !== null ? agreedSatpoint(inscriptionId, address) : null,
      );
    } catch {
      // Leave it cold rather than caching the failure: storing null here would
      // read back as "no owner", and a thrown lookup cannot tell an unowned
      // inscription from an unreachable indexer.
    } finally {
      inFlight.delete(inscriptionId);
    }
  })();
  keepAlive(work);
}

export interface PublicOwnerResult {
  /** Live holder, or null when this request has no confirmed answer. */
  address: string | null;
  /**
   * True when the answer is null only because we chose not to wait for the
   * throttled indexer call. Lets the UI say "checking" instead of implying the
   * indexer is down.
   */
  pending: boolean;
  /**
   * When the answer was cached (ISO), on a cache hit. A display dates the holder
   * with this, never with a later check of another caller.
   */
  checkedAt?: string;
  /**
   * `<txid>:<vout>:<offset>` of the output the sources agreed holds the
   * inscription, from the same check as `address`. Absent when unknown.
   */
  satpoint?: string;
}

/**
 * Deed holder for a public page render, without ever awaiting the throttle.
 *
 * Synchronous by design: an `async` signature would invite a caller to believe
 * awaiting it does something useful.
 */
export function lookupOwnerForRender(inscriptionId: string | null): PublicOwnerResult {
  if (!inscriptionId) return { address: null, pending: false };

  const hit = readFresh(inscriptionId, Date.now());
  if (hit) {
    return {
      address: hit.address,
      pending: false,
      checkedAt: new Date(hit.ts).toISOString(),
      ...(hit.address !== null && hit.satpoint ? { satpoint: hit.satpoint } : {}),
    };
  }

  scheduleWarm(inscriptionId);
  return { address: null, pending: true };
}
