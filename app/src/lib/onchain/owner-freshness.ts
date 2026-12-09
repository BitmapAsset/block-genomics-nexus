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
  /** When the indexer answered, not when the entry was read. */
  observedAt: number;
}

const observations = new Map<string, Observation>();
const inFlight = new Map<string, Promise<AgreedOwner | null>>();

interface ChainRecord {
  /** Last time any source named a holder. */
  lastOkAt: number | null;
  /** First failed check after the last success; null while sources answer. */
  unavailableSince: number | null;
}

const chainRecords = new Map<string, ChainRecord>();

/** One holder lookup across every source. null = no two sources agree on a holder. */
async function queryHolder(inscriptionId: string): Promise<AgreedOwner | null> {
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
    return {
      address: verdict.address,
      satpoint: verdict.satpoint,
      source: verdict.sources[0],
      sources: verdict.sources,
      ...(ordAgreed && fromOrd?.delegate ? { delegate: fromOrd.delegate } : {}),
    };
  }
  if (verdict.state === 'disputed') {
    forgetLocations(inscriptionId);
    console.warn(
      `[owner-freshness] sources disagree on ${inscriptionId}: ` +
        answers.map((a) => a.source + '=' + a.state + (a.state === 'ok' ? '' : '/' + a.reason)).join(' '),
    );
    return null;
  }
  console.warn(`[owner-freshness] no two sources agree on ${inscriptionId} (${verdict.reason})`);
  return null;
}

function recordOutcome(inscriptionId: string, owner: AgreedOwner | null, at: number): void {
  const rec = chainRecords.get(inscriptionId) ?? { lastOkAt: null, unavailableSince: null };
  if (owner) {
    rec.lastOkAt = at;
    rec.unavailableSince = null;
  } else if (rec.unavailableSince === null) {
    rec.unavailableSince = at;
  }
  chainRecords.set(inscriptionId, rec);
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
  if (freshness === 'display') {
    const cached = observations.get(inscriptionId);
    if (cached) {
      const ttl = cached.owner === null ? DISPLAY_NULL_TTL_MS : DISPLAY_TTL_MS;
      if (Date.now() - cached.observedAt < ttl) {
        return cached.owner;
      }
    }
  }

  // Coalesce. An open query is live, so joining it satisfies the auth invariant
  // just as well as starting another one would — and starting another would
  // queue behind the ord client's global throttle for no extra freshness.
  const open = inFlight.get(inscriptionId);
  if (open) return open;

  const query = (async () => {
    const owner = await queryHolder(inscriptionId);
    const observedAt = Date.now();
    observations.set(inscriptionId, { owner, observedAt });
    recordOutcome(inscriptionId, owner, observedAt);
    return owner;
  })().finally(() => {
    inFlight.delete(inscriptionId);
  });

  inFlight.set(inscriptionId, query);
  return query;
}

/** Convenience for callers that only need the holder address. */
export async function resolveInscriptionOwnerAddress(
  inscriptionId: string,
  freshness: OwnerFreshness,
): Promise<string | null> {
  return (await resolveInscriptionOwner(inscriptionId, freshness))?.address ?? null;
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
}

export interface OwnerAvailability {
  /**
   * `ok`: the latest check named a holder. `unavailable`: it did not (every
   * source failed or could not place the inscription). `unchecked`: this
   * process has not asked about the inscription yet.
   */
  chain: 'ok' | 'unavailable' | 'unchecked';
  /** Source of the latest answer: an ord host label or `esplora:<host>`. */
  source: string | null;
  /** When the latest check finished. */
  checkedAt: string | null;
  /** Last time a source named a holder, as far as this process knows. */
  lastVerifiedAt: string | null;
  /** Since when no source has, while `chain` is `unavailable`. */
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
    return { chain: 'unchecked', source: null, checkedAt: null, lastVerifiedAt: isoOrNull(rec?.lastOkAt), unavailableSince: null };
  }
  const ok = obs.owner !== null;
  return {
    chain: ok ? 'ok' : 'unavailable',
    source: ok ? obs.owner?.source ?? null : null,
    checkedAt: isoOrNull(obs.observedAt),
    lastVerifiedAt: isoOrNull(rec?.lastOkAt),
    unavailableSince: ok ? null : isoOrNull(rec?.unavailableSince),
  };
}

/** Test seam: drop all state so a suite can simulate a cold process. */
export function __resetOwnerObservations(): void {
  observations.clear();
  inFlight.clear();
  chainRecords.clear();
}
