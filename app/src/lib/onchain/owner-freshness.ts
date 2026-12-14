/**
 * Two-tier owner resolution: a display cache and a live authorization tier.
 *
 * WHY THIS EXISTS
 * The protocol's core guarantee is that authorization follows LIVE on-chain
 * bitmap ownership at action time. Before this module, every owner lookup went
 * through one 5-minute memo, so an authorization decision could be served from
 * an observation taken up to 5 minutes earlier. The real guarantee was
 * therefore "within 5 minutes of a sale", not "at action time" — a seller kept
 * write authority over land they had already sold for the rest of the window.
 *
 * The fix is NOT "never cache". One global memo conflated two questions with
 * very different tolerances:
 *
 *   - DISPLAY ("who is shown as the owner of this block?") — minutes of
 *     staleness are harmless, and the read volume is high.
 *   - AUTH    ("may this wallet mutate this block right now?") — staleness IS
 *     the security bound, and the write volume is comparatively tiny.
 *
 * THE AUTH INVARIANT
 * An authorization lookup NEVER reads a stored observation. It always performs
 * — or joins — an indexer query that is in flight at decision time.
 *
 * This is deliberately an invariant rather than a short TTL. A tuned "auth
 * staleness" parameter is exactly the kind of number that gets raised later for
 * a latency win, silently reopening the window this module was written to
 * close. "Auth never reads cache" is a property a reviewer can check by
 * reading one function; "auth staleness is currently 10s" is a property that
 * has to be re-audited every time someone touches a constant.
 *
 * WHAT THAT DOES AND DOES NOT GUARANTEE
 * It guarantees WE hold no stale answer. It does not make the answer
 * instantaneous, and this module must not be described as if it did:
 *
 *   - The answer comes from an HTTP response, so it reflects indexer state from
 *     up to one request duration ago (ord.ts caps that at an 8s timeout).
 *   - The upstream indexer carries its own propagation delay. ordinals.com
 *     serves JSON only from the `/r/inscription/<id>` endpoint, which may be
 *     cached by a CDN (observed uncached on 2026-10-14), so a fresh transfer
 *     could lag there regardless of what we do (see lib/onchain/ord.ts).
 *     Pointing ORD_BASE_URL at a self-hosted ord instance removes that term.
 *
 * SECOND-ORDER EFFECT: INDEXER LOAD
 * Every lookup asks the ord host and both Esplora providers, also when ord
 * answers: a holder needs two agreeing hosts, so no source is skipped. What
 * keeps that bounded:
 *
 *   1. ord.ts self-throttles to ~1 request/sec process-wide, and the sat
 *      tracker runs at most four checks (eight Esplora requests) at once per
 *      process; a repeat check from cached locations is one `outspend` call
 *      per provider.
 *   2. Request coalescing (single-flight) collapses concurrent lookups for the
 *      same inscription into ONE query, so a burst of writes against one block
 *      costs one round of requests rather than N.
 *
 * The paths that were being cache-served (experiences, agent register,
 * delegation listings) are low-frequency owner operations, and they warm the
 * display cache for free.
 *
 * SCOPE: the display cache is per-process (a module-level Map), so serverless
 * instances each keep their own. That can only make a display read fresher than
 * its TTL (a cold instance queries live), never staler.
 *
 * PROVIDERS: every lookup asks, in parallel, the ord hosts (lib/onchain/ord.ts,
 * with its own failover: one answer, one source, however many hosts are set)
 * and each Esplora provider's own trace (lib/onchain/sat-tracker.ts). A holder
 * is named only when answers from at least two distinct hosts agree and none
 * contradicts them (lib/onchain/holder-agreement.ts); anything less is null,
 * as an outage is. Every check records which sources agreed and, per
 * inscription, when sources last agreed and since when they have not, so an
 * outage can be reported as an outage (`getOwnerAvailability`) rather than as
 * an unverified owner. That record is per-process like the cache.
 */

import { getInscriptionOwner as ordGetInscriptionOwner, type InscriptionOwner } from '@/lib/onchain/ord';
import { forgetLocations, isSatTrackerEnabled, traceEachProvider } from '@/lib/onchain/sat-tracker';
import { agreeOnHolder, type SourceAnswer } from '@/lib/onchain/holder-agreement';

/** A holder that at least two distinct hosts named; `source` is `sources[0]`. */
export type AgreedOwner = InscriptionOwner & { sources: string[] };

/** Why the latest holder quorum check succeeded or could not name a holder. */
export type QuorumReason = 'agreed' | 'one_source' | 'no_source' | 'disputed';

/** Full result of a holder quorum check, carrying why it agreed or failed closed. */
export interface OwnerResolution {
  owner: AgreedOwner | null;
  quorumReason: QuorumReason;
  sources: string[];
}

/** How old an observation may be when a DISPLAY/READ path serves it. */
export const DISPLAY_TTL_MS = 5 * 60 * 1000;

/**
 * How old a cached `null` (no confirmed holder) observation may be when a
 * DISPLAY/READ path serves it. Shorter than `DISPLAY_TTL_MS` so a brief
 * failure clears quickly, while a real outage fails again on retry and keeps
 * `unavailableSince` pinned. A `null` never reads as a match (the page is
 * never greener than the API).
 */
export const DISPLAY_NULL_TTL_MS = 30 * 1000;

/**
 * Which staleness bound applies.
 *
 * Required at every call site — there is no default, so a new caller cannot
 * silently inherit display staleness for an authorization decision.
 */
export type OwnerFreshness = 'auth' | 'display';

interface Observation {
  owner: AgreedOwner | null;
  quorumReason: QuorumReason;
  sources: string[];
  /** When the indexer answered, not when the entry was read. */
  observedAt: number;
}

const observations = new Map<string, Observation>();
const inFlight = new Map<string, Promise<OwnerResolution>>();

interface ChainRecord {
  /** Last time two distinct hosts agreed on a holder. */
  lastOkAt: number | null;
  /** Last holder address two distinct hosts agreed on (preserved across outages). */
  lastVerifiedOwner: string | null;
  /** First failed check after the last success; null while sources answer. */
  unavailableSince: number | null;
}

const chainRecords = new Map<string, ChainRecord>();

/** One holder lookup across every source. owner === null when no two sources agree. */
async function queryHolder(inscriptionId: string): Promise<OwnerResolution> {
  const [fromOrd, esplora] = await Promise.all([
    ordGetInscriptionOwner(inscriptionId),
    isSatTrackerEnabled() ? traceEachProvider(inscriptionId) : Promise.resolve([] as SourceAnswer[]),
  ]);
  const answers: SourceAnswer[] = [];
  if (fromOrd) {
    const label = fromOrd.source ?? 'ord';
    answers.push({ source: label, host: label, state: 'ok', address: fromOrd.address, satpoint: fromOrd.satpoint });
  }
  answers.push(...esplora);

  const verdict = agreeOnHolder(answers);
  if (verdict.state === 'agreed') {
    const ordAgreed = fromOrd !== null && verdict.sources.includes(fromOrd.source ?? 'ord');
    const owner: AgreedOwner = {
      address: verdict.address,
      satpoint: verdict.satpoint,
      source: verdict.sources[0],
      sources: verdict.sources,
      ...(ordAgreed && fromOrd?.delegate ? { delegate: fromOrd.delegate } : {}),
    };
    return { owner, quorumReason: 'agreed', sources: verdict.sources };
  }
  if (verdict.state === 'disputed') {
    forgetLocations(inscriptionId);
    console.warn(
      `[owner-freshness] sources disagree on ${inscriptionId}: ` +
        answers.map((a) => a.source + '=' + a.state + (a.state === 'ok' ? '' : '/' + a.reason)).join(' '),
    );
    return { owner: null, quorumReason: 'disputed', sources: verdict.sources };
  }
  console.warn(`[owner-freshness] no two sources agree on ${inscriptionId} (${verdict.reason})`);
  return { owner: null, quorumReason: verdict.reason, sources: verdict.sources };
}

function recordOutcome(inscriptionId: string, owner: AgreedOwner | null, at: number): void {
  const rec = chainRecords.get(inscriptionId) ?? {
    lastOkAt: null,
    lastVerifiedOwner: null,
    unavailableSince: null,
  };
  if (owner) {
    rec.lastOkAt = at;
    rec.lastVerifiedOwner = owner.address;
    rec.unavailableSince = null;
  } else if (rec.unavailableSince === null) {
    rec.unavailableSince = at;
  }
  chainRecords.set(inscriptionId, rec);
}

/**
 * Current on-chain holder of an inscription together with the quorum reason
 * (`agreed | one_source | no_source | disputed`) and sources.
 *
 * Keeps the exact same auth/display tier and fail-closed invariants as
 * `resolveInscriptionOwner`: `owner` is non-null ONLY on `agreed`.
 */
export async function resolveInscriptionOwnerWithReason(
  inscriptionId: string,
  freshness: OwnerFreshness,
): Promise<OwnerResolution> {
  if (freshness === 'display') {
    const cached = observations.get(inscriptionId);
    if (cached) {
      const ttl = cached.owner === null ? DISPLAY_NULL_TTL_MS : DISPLAY_TTL_MS;
      if (Date.now() - cached.observedAt < ttl) {
        return { owner: cached.owner, quorumReason: cached.quorumReason, sources: cached.sources };
      }
    }
  }

  // Coalesce. An open query is live, so joining it satisfies the auth invariant
  // just as well as starting another one would — and starting another would
  // queue behind the ord client's global throttle for no extra freshness.
  const open = inFlight.get(inscriptionId);
  if (open) return open;

  const query = (async () => {
    const result = await queryHolder(inscriptionId);
    const observedAt = Date.now();
    observations.set(inscriptionId, {
      owner: result.owner,
      quorumReason: result.quorumReason,
      sources: result.sources,
      observedAt,
    });
    recordOutcome(inscriptionId, result.owner, observedAt);
    return result;
  })().finally(() => {
    inFlight.delete(inscriptionId);
  });

  inFlight.set(inscriptionId, query);
  return query;
}

/**
 * Current on-chain holder of an inscription.
 *
 * FAILS CLOSED: returns null when the indexer is down / non-200 / unparsable.
 * null means "on-chain truth unavailable", NOT "no owner" — callers must never
 * read it as a match or a transfer trigger.
 *
 * A null result is stored for the DISPLAY tier only, for `DISPLAY_NULL_TTL_MS`
 * (each retry during a real outage fails again and leaves `unavailableSince`
 * pinned, and `null` never reads as a match). Auth never reads it back,
 * which matters more than it first appears: an outage makes ownership
 * INDETERMINATE, and some auth callers fall back to the DB snapshot when it is.
 * Under the old shared memo, one failed lookup pinned every authorization for
 * that inscription to the snapshot for a full 5 minutes.
 */
export async function resolveInscriptionOwner(
  inscriptionId: string,
  freshness: OwnerFreshness,
): Promise<AgreedOwner | null> {
  return (await resolveInscriptionOwnerWithReason(inscriptionId, freshness)).owner;
}

/** Convenience for callers that only need the holder address. */
export async function resolveInscriptionOwnerAddress(
  inscriptionId: string,
  freshness: OwnerFreshness,
): Promise<string | null> {
  return (await resolveInscriptionOwner(inscriptionId, freshness))?.address ?? null;
}

/**
 * The holder and the output (`<txid>:<vout>:<offset>`) the latest check for an
 * inscription agreed on, read from memory only: never a request. Null when the
 * latest check named no holder. The render cache reads it right after its own
 * check, so the output it keeps belongs to the holder it keeps
 * (lib/publicOwnerLookup.ts compares the two addresses).
 */
export function peekAgreedHolder(inscriptionId: string): { address: string; satpoint: string } | null {
  const owner = observations.get(inscriptionId)?.owner;
  return owner ? { address: owner.address, satpoint: owner.satpoint } : null;
}

/**
 * Drop the stored observation for an inscription.
 *
 * Called once a transfer has been processed: a new on-chain owner has just been
 * established, so an observation from before the flip is known-stale and should
 * not serve even a display read.
 */
export function invalidateInscriptionOwner(inscriptionId: string): void {
  observations.delete(inscriptionId);
  const rec = chainRecords.get(inscriptionId);
  if (rec) rec.lastVerifiedOwner = null;
  for (const fn of invalidationListeners.values()) {
    try {
      fn(inscriptionId);
    } catch {
      // A listener's failure must not stop the invalidation.
    }
  }
}

const invalidationListeners = new Map<string, (inscriptionId: string) => void>();

/**
 * Called on every `invalidateInscriptionOwner`, so a cache built on these
 * observations in THIS server instance (the page render cache,
 * lib/publicOwnerLookup.ts) drops its entry too instead of serving a
 * known-stale holder for its TTL. Other instances are not reached: they keep
 * their entries until their own expiry. Keyed by a fixed name, so a module
 * evaluated twice (dev hot reload) replaces its listener instead of adding one.
 */
export function onInscriptionOwnerInvalidated(key: string, fn: (inscriptionId: string) => void): void {
  invalidationListeners.set(key, fn);
}

export interface OwnerAvailability {
  /**
   * `ok`: the latest check named a holder. `unavailable`: it did not (every
   * source failed, only one source answered, or sources disagreed). `unchecked`:
   * this process has not asked about the inscription yet.
   */
  chain: 'ok' | 'unavailable' | 'unchecked';
  /** Source of the latest answer: an ord host label or `esplora:<host>`. */
  source: string | null;
  /** Sources from the latest check (agreeing hosts when `agreed`). */
  sources: string[];
  /** Quorum outcome of the latest check, or null when `unchecked`. */
  quorumReason: QuorumReason | null;
  /** When the latest check finished. */
  checkedAt: string | null;
  /** Last time two distinct hosts agreed on a holder, as far as this process knows. */
  lastVerifiedAt: string | null;
  /** Last holder address two distinct hosts agreed on, preserved across outages. */
  lastVerifiedOwner: string | null;
  /** Since when no two sources have agreed, while `chain` is `unavailable`. */
  unavailableSince: string | null;
}

const isoOrNull = (ms: number | null | undefined) => (typeof ms === 'number' ? new Date(ms).toISOString() : null);

/**
 * What the latest holder check for an inscription established. Reads memory
 * only; it never queries, so it is safe on any read path. Not an
 * authorization input: an auth decision calls `resolveInscriptionOwner`.
 */
export function getOwnerAvailability(inscriptionId: string): OwnerAvailability {
  const obs = observations.get(inscriptionId);
  const rec = chainRecords.get(inscriptionId);
  if (!obs) {
    return {
      chain: 'unchecked',
      source: null,
      sources: [],
      quorumReason: null,
      checkedAt: null,
      lastVerifiedAt: isoOrNull(rec?.lastOkAt),
      lastVerifiedOwner: rec?.lastVerifiedOwner ?? null,
      unavailableSince: null,
    };
  }
  const ok = obs.owner !== null;
  return {
    chain: ok ? 'ok' : 'unavailable',
    source: ok ? obs.owner?.source ?? null : null,
    sources: obs.sources,
    quorumReason: obs.quorumReason,
    checkedAt: isoOrNull(obs.observedAt),
    lastVerifiedAt: isoOrNull(rec?.lastOkAt),
    lastVerifiedOwner: rec?.lastVerifiedOwner ?? null,
    unavailableSince: ok ? null : isoOrNull(rec?.unavailableSince),
  };
}

/** Test seam: drop all state so a suite can simulate a cold process. */
export function __resetOwnerObservations(): void {
  observations.clear();
  inFlight.clear();
  chainRecords.clear();
}
