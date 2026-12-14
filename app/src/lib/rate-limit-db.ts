/**
 * Durable, cross-instance fixed-window rate limiter backed by Postgres.
 *
 * The in-memory limiter (`rate-limit.ts`) only bounds a single warm Vercel lambda
 * — each instance has isolated memory, so it is not a global quota. This limiter
 * enforces a GLOBAL window count via a single atomic statement
 * (`INSERT ... ON CONFLICT DO UPDATE`), so concurrent hits across every lambda
 * serialize on the row lock and cannot over-admit.
 *
 * WHEN THE STORE FAILS. This is defense-in-depth against flooding, NOT the auth
 * gate (challenge consume, BIP-322 verify, and ownership checks remain the real
 * gates), so a limiter-infra problem must never take the site down: the limiter
 * never answers 5xx and never refuses everything. What it does instead:
 *   1. A lock timeout, serialization failure or deadlock is retried once, at once.
 *   2. If the store still fails, a bucket in SENSITIVE_RATE_LIMIT_BUCKETS (the
 *      sign-in and challenge paths an attacker would flood while the limiter
 *      table is down) falls back to a small in-memory fixed window per server
 *      instance: FALLBACK_LIMIT per FALLBACK_WINDOW_MS per key (or the bucket's
 *      own rate per minute if lower, see fallbackLimitFor), in a map capped
 *      at FALLBACK_MAX_KEYS (oldest entry evicted first). Over it the caller
 *      gets the same 429 + Retry-After as from the durable limiter.
 *   3. Every other bucket (public reads, upstream budgets, sandbox quotas)
 *      allows the request, as before.
 * Each failure logs one structured warning with its bucket, at most one line
 * per bucket per FALLBACK_LOG_INTERVAL_MS (with a count of the ones held back),
 * so a database outage cannot flood the log. Keys (which carry IPs) are not logged.
 * The limiter table shares its database with challenges and sessions, so when
 * it is down those paths mostly fail on their own reads too; the fallback is
 * there for the partial cases (a locked or slow limiter row, a missing table).
 */

import prisma from '@/lib/prisma';
import { safeErrorText } from '@/lib/safe-text';

export interface RateLimitResult {
  allowed: boolean;
  /** Hits recorded so far in the current window (post-increment). */
  count: number;
  limit: number;
  /** Epoch ms at which the current window rolls over. */
  resetAt: number;
  /** Seconds until the window resets — suitable for a `Retry-After` header. */
  retryAfterSec: number;
  /**
   * Set only when the durable store failed: 'fallback' = decided by the
   * in-memory limit (limit/resetAt are the fallback's), 'open' = allowed unchecked.
   */
  degraded?: 'fallback' | 'open';
}

/**
 * Buckets that get the in-memory fallback limit when the durable store fails.
 * A bucket is the part of the key before the first ':' (enforceRateLimit keys are
 * `${bucket}:${identity}`; the direct callers use `challenge:${ip}` and the like).
 * Extend this list for a new sign-in or challenge path; read paths stay off it.
 */
export const SENSITIVE_RATE_LIMIT_BUCKETS: string[] = [
  'challenge', // POST /api/v1/challenge
  'session-start', // POST /api/v1/session/start
  'session-verify', // POST /api/v1/session/verify
  'v1-auth-verify-post', // POST /api/v1/auth/verify (wallet sign-in)
];

/** Per key, per server instance, while the durable store is failing. */
export const FALLBACK_LIMIT = 10;
export const FALLBACK_WINDOW_MS = 60_000;
/** The fallback map never holds more keys than this. */
export const FALLBACK_MAX_KEYS = 5_000;
/** At most one store-failure log line per bucket per this many ms. */
export const FALLBACK_LOG_INTERVAL_MS = 60_000;

/** The bucket part of a limiter key: everything before the first ':'. */
export function bucketOf(key: string): string {
  const i = key.indexOf(':');
  return i === -1 ? key : key.slice(0, i);
}

/** Postgres SQLSTATEs worth one immediate retry: serialization failure, deadlock, lock not available (lock_timeout). */
const RETRYABLE_SQLSTATES = new Set(['40001', '40P01', '55P03']);

/**
 * The SQLSTATE as Prisma 6 prints it in a failed raw query's message. Both
 * engines use one template; in @prisma/client 6.19.3, runtime/client.js:
 *   new PrismaClientKnownRequestError(`Raw query failed. Code: \`${e.cause.originalCode ?? "N/A"}\`.
 *     Message: \`${e.cause.originalMessage ?? ...}\``, "P2010", ...)
 * e.g. "Raw query failed. Code: `40001`. Message: `could not serialize access due to concurrent update`".
 * A bare 40001 elsewhere in a message (a port, an id) does not count.
 */
const RAW_QUERY_SQLSTATE = /Raw query failed\. Code: `(40001|40P01|55P03)`/;

/** Postgres's own wording for the three (errcodes 40001, 40P01, 55P03 via lock_timeout). */
const POSTGRES_RETRYABLE_TEXT = /could not serialize access|deadlock detected|canceling statement due to lock timeout/i;

/**
 * True for a lock timeout, serialization failure or deadlock: Prisma's P2034
 * (write conflict or deadlock), the SQLSTATE in `code`, `meta.code` (engine P2010)
 * or the driver adapter's `meta.driverAdapterError.cause.originalCode`, or the
 * message in the two exact forms above. A pool timeout (P2024) or a dead
 * connection is not retried: a second try would only add load. Never throws.
 */
export function isRetryableLimiterError(e: unknown): boolean {
  try {
    if (!e || typeof e !== 'object') return false;
    const o = e as {
      code?: unknown;
      meta?: { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } } | null;
      message?: unknown;
    };
    if (o.code === 'P2034') return true;
    for (const c of [o.code, o.meta?.code, o.meta?.driverAdapterError?.cause?.originalCode]) {
      if (typeof c === 'string' && RETRYABLE_SQLSTATES.has(c)) return true;
    }
    const msg = typeof o.message === 'string' ? o.message : '';
    return RAW_QUERY_SQLSTATE.test(msg) || POSTGRES_RETRYABLE_TEXT.test(msg);
  } catch {
    return false;
  }
}

/**
 * The fallback's per-key limit for one bucket: FALLBACK_LIMIT per minute, or the
 * bucket's own durable rate per minute if that is lower (at least 1 when the
 * durable limit allows anything, so a 5-per-hour bucket still lets one call a
 * minute through instead of none).
 */
export function fallbackLimitFor(limit: number, windowMs: number): number {
  if (!(limit > 0) || !(windowMs > 0)) return 0;
  const perMinute = Math.floor((limit * FALLBACK_WINDOW_MS) / windowMs);
  return Math.max(1, Math.min(FALLBACK_LIMIT, perMinute));
}

/** The in-memory fixed-window limiter used only while the durable store fails. */
export interface FallbackLimiter {
  /** Record one hit for `key` and return the post-increment count and its window start. */
  hit(key: string, nowMs: number): { count: number; windowStart: number };
  /** Keys currently held. */
  size(): number;
}

export function createFallbackLimiter(opts: { maxKeys?: number } = {}): FallbackLimiter {
  const windowMs = FALLBACK_WINDOW_MS;
  const maxKeys = Math.max(1, opts.maxKeys ?? FALLBACK_MAX_KEYS);
  // Map keeps insertion order; an entry is re-inserted when its window rolls,
  // so the first key is always the one least recently opened.
  const entries = new Map<string, { windowStart: number; count: number }>();
  return {
    hit(key, nowMs) {
      const windowStart = windowStartFor(nowMs, windowMs);
      const cur = entries.get(key);
      if (cur && cur.windowStart === windowStart) {
        cur.count += 1;
        return { count: cur.count, windowStart };
      }
      if (cur) entries.delete(key);
      while (entries.size >= maxKeys) {
        const oldest = entries.keys().next().value as string;
        entries.delete(oldest);
      }
      entries.set(key, { windowStart, count: 1 });
      return { count: 1, windowStart };
    },
    size: () => entries.size,
  };
}

/** One per server instance. */
const defaultFallback = createFallbackLimiter();

/** Per-bucket log throttle for store failures; buckets are code constants, so this stays small. */
const lastLogByBucket = new Map<string, { at: number; suppressed: number }>();

function logStoreFailure(
  bucket: string,
  mode: 'fallback' | 'open',
  retried: boolean,
  e: unknown,
  now: number
): void {
  // Logging is best effort: rateLimitDurable promises never to throw.
  try {
    const last = lastLogByBucket.get(bucket);
    if (last && now - last.at < FALLBACK_LOG_INTERVAL_MS) {
      last.suppressed += 1;
      return;
    }
    if (!last && lastLogByBucket.size >= 200) lastLogByBucket.clear();
    lastLogByBucket.set(bucket, { at: now, suppressed: 0 });
    console.warn(
      '[rate-limit-db]',
      JSON.stringify({
        event: 'rate_limit_store_error',
        bucket,
        mode,
        retried,
        suppressedSinceLastLog: last?.suppressed ?? 0,
        error: safeErrorText(e, 300),
      })
    );
  } catch {
    /* a log line is not worth a failed request */
  }
}

/** Tests only: forget the log throttle so each case sees its first log line. */
export function resetRateLimitLogThrottleForTests(): void {
  lastLogByBucket.clear();
}

/**
 * The atomic counter seam. The production impl hits Postgres; tests inject an
 * in-memory counter that mirrors the same atomic upsert semantics.
 */
export interface RateCounter {
  /** Atomically record one hit for (key, window) and return the post-increment count. */
  hit(key: string, windowStartMs: number, windowMs: number): Promise<number>;
}

/** Fixed-window bucket start (epoch-aligned) for `nowMs`. */
export function windowStartFor(nowMs: number, windowMs: number): number {
  return Math.floor(nowMs / windowMs) * windowMs;
}

/**
 * Postgres-backed atomic counter. One statement:
 *   - first hit in a window INSERTs count=1;
 *   - subsequent hits in the SAME window increment (row-locked, no lost updates);
 *   - the first hit of a NEW window resets count to 1 (the CASE on windowStart).
 * `RETURNING "count"` gives the caller the exact post-increment value.
 */
export const prismaRateCounter: RateCounter = {
  async hit(key, windowStartMs, windowMs) {
    const windowStart = new Date(windowStartMs);
    const expiresAt = new Date(windowStartMs + windowMs);
    const rows = await prisma.$queryRaw<Array<{ count: number }>>`
      INSERT INTO "ApiRateLimit" ("key", "windowStart", "count", "expiresAt")
      VALUES (${key}, ${windowStart}, 1, ${expiresAt})
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN "ApiRateLimit"."windowStart" = ${windowStart}
                       THEN "ApiRateLimit"."count" + 1 ELSE 1 END,
        "windowStart" = ${windowStart},
        "expiresAt" = ${expiresAt}
      RETURNING "count";
    `;
    return Number(rows[0]?.count ?? 1);
  },
};

/**
 * Record one hit against `key` and decide if it is within `limit` per `windowMs`.
 * Never throws. On a store failure see the header comment: one retry for lock /
 * serialization errors, then the in-memory fallback for a sensitive bucket, or
 * allow for any other bucket.
 *
 * @param opts.now       Override the clock (tests).
 * @param opts.counter   Override the atomic counter seam (tests).
 * @param opts.fallback  Override the in-memory fallback limiter (tests).
 */
export async function rateLimitDurable(
  key: string,
  limit: number,
  windowMs: number,
  opts: { now?: number; counter?: RateCounter; fallback?: FallbackLimiter } = {}
): Promise<RateLimitResult> {
  const now = opts.now ?? Date.now();
  const counter = opts.counter ?? prismaRateCounter;
  const windowStart = windowStartFor(now, windowMs);
  const resetAt = windowStart + windowMs;
  const retryAfterSec = Math.max(1, Math.ceil((resetAt - now) / 1000));
  let failure: unknown;
  let retried = false;
  try {
    const count = await counter.hit(key, windowStart, windowMs);
    return { allowed: count <= limit, count, limit, resetAt, retryAfterSec };
  } catch (e: unknown) {
    failure = e;
  }
  if (isRetryableLimiterError(failure)) {
    retried = true;
    try {
      const count = await counter.hit(key, windowStart, windowMs);
      return { allowed: count <= limit, count, limit, resetAt, retryAfterSec };
    } catch (e: unknown) {
      failure = e;
    }
  }

  const bucket = bucketOf(key);
  if (!SENSITIVE_RATE_LIMIT_BUCKETS.includes(bucket)) {
    // A read path: a limiter outage admits the request, as it always has.
    logStoreFailure(bucket, 'open', retried, failure, now);
    return { allowed: true, count: 0, limit, resetAt, retryAfterSec, degraded: 'open' };
  }

  logStoreFailure(bucket, 'fallback', retried, failure, now);
  const fbLimit = fallbackLimitFor(limit, windowMs);
  const fb = (opts.fallback ?? defaultFallback).hit(key, now);
  const fbResetAt = fb.windowStart + FALLBACK_WINDOW_MS;
  return {
    allowed: fb.count <= fbLimit,
    count: fb.count,
    limit: fbLimit,
    resetAt: fbResetAt,
    retryAfterSec: Math.max(1, Math.ceil((fbResetAt - now) / 1000)),
    degraded: 'fallback',
  };
}

/** Best-effort client IP for keying. Vercel sets `x-forwarded-for`. */
export function clientIpFrom(req: { headers: { get(name: string): string | null } }): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.headers.get('x-real-ip')?.trim() || 'unknown';
}

/** Delete rate-limit rows whose window has already expired. Best-effort housekeeping. */
export async function cleanupRateLimits(): Promise<void> {
  try {
    await prisma.apiRateLimit.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  } catch {
    /* best-effort */
  }
}
