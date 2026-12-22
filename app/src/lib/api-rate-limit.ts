/**
 * One-line durable rate limiting for API routes.
 *
 * Background: only a handful of routes carried any limit, and `/mcp` used the
 * in-memory limiter — which on Vercel bounds a single warm lambda, not the
 * fleet. Ten instances meant ten times the advertised ceiling, and a cold start
 * reset the counter to zero. This wraps the Postgres-backed limiter
 * (`rate-limit-db.ts`) so a route gains a real, cross-instance limit in one call.
 *
 * WHY POSTGRES: it is the only durable store this app already owns. Redis /
 * Upstash / Vercel KV would be a better fit for pure counters — cheaper writes,
 * native TTL — but every one of them is a new paid dependency, which is not ours
 * to add. The tradeoff we accept: each limited request costs one indexed upsert
 * on the primary. That is real load, so limits here are deliberately generous
 * (abuse control, not fine-grained quota) and windows are coarse. If limiter
 * write volume ever shows up in DB metrics, moving `ApiRateLimit` to Redis is a
 * drop-in swap behind the `RateCounter` seam — no route changes.
 *
 * WHEN THE STORE FAILS, inherited from the durable limiter (rate-limit-db.ts): a
 * public read bucket admits the request; a bucket in SENSITIVE_RATE_LIMIT_BUCKETS
 * (wallet sign-in) gets a small per-instance in-memory limit and the usual 429.
 * Never a 5xx. The auth gates (challenge consume, BIP-322, ownership) are
 * elsewhere and fail CLOSED.
 */

import crypto from 'crypto';
import { NextResponse } from 'next/server';
import {
  rateLimitDurable,
  clientIpFrom,
  FALLBACK_WINDOW_MS,
  type FallbackLimiter,
  type RateCounter,
  type RateLimitResult,
} from '@/lib/rate-limit-db';
import { sandboxKeyFromHeaders } from '@/lib/sandbox-tier';
import { isLiveSandboxKey, type SandboxKeyLookup } from '@/lib/sandbox-keys';
import { authenticateSession, sessionTokenFromHeaders, type SessionLookup } from '@/lib/verified-sessions';

/** Default ceiling for an anonymous public read, per identity, per minute. */
export const PUBLIC_READ_LIMIT = 120;
export const PUBLIC_READ_WINDOW_MS = 60_000;

/**
 * Ceiling for an authenticated world write (create / update / delete), per
 * identity, per minute.
 *
 * Lower than the public read ceiling because each of these costs a live indexer
 * call before it costs a database write, so an unlimited caller could turn our
 * ownership gate into a request amplifier pointed at ordinals.com. Still well
 * above a human building in the editor, who batches.
 */
export const WORLD_WRITE_LIMIT = 60;

/** Batch writes carry up to 100 sub-ops each, so they get a tighter ceiling. */
export const WORLD_BATCH_LIMIT = 20;

/**
 * Ceiling for an experience write (register / update / remove), per identity,
 * per minute.
 *
 * Tighter than a world write because an experience write costs strictly more
 * than one: a live indexer call for the ownership gate, AND an outbound probe to
 * an owner-supplied host. That second cost is the reason for the lower number —
 * without it, our registry becomes a request amplifier aimed at a third party of
 * the caller's choosing. Still far above any real operator, who registers an
 * experience once and edits it rarely.
 */
export const EXPERIENCE_WRITE_LIMIT = 20;

/**
 * Ceiling for creating an estate, per identity, per minute. Same amplification
 * concern as a world write — one live indexer call per attempt — against a
 * surface a real owner touches a handful of times, so it sits at the tighter end.
 */
export const ESTATE_WRITE_LIMIT = 20;

/**
 * Ceiling for the public integrity-verify route, per identity, per minute.
 *
 * The local half is pure computation, but `?remote=1` makes an outbound fetch,
 * so this shares the amplification concern above and is limited accordingly.
 */
export const EXPERIENCE_VERIFY_LIMIT = 30;

/**
 * Ceiling for wallet sign-in (`POST /api/v1/auth/verify`), per identity, per
 * minute. Each attempt costs a BIP-322 verification and a DB nonce consume, and
 * a block claim adds a live indexer call. Same number as the session/verify
 * route that the MCP `bg_verify_submit` tool calls; a person signs in a few
 * times, not twenty.
 */
export const AUTH_VERIFY_LIMIT = 20;

/** Anything exposing a `headers.get` — NextRequest, Request, or a test stub. */
export type RateLimitedRequest = { headers: { get(name: string): string | null } };

export interface RateLimitOptions extends IdentityOptions {
  /** Route-specific name so different routes get independent buckets. */
  bucket: string;
  limit?: number;
  windowMs?: number;
  counter?: RateCounter;
  /** Override the store-failure fallback limiter (tests). */
  fallback?: FallbackLimiter;
}

export interface IdentityOptions {
  now?: number;
  /** Override the session lookup (tests). */
  lookupSession?: SessionLookup;
  /** Override the sandbox-key lookup (tests). */
  lookupSandboxKey?: SandboxKeyLookup;
}

/**
 * Identity used for keying, most specific first.
 *
 * Credential-keyed beats IP-keyed: a whole office behind one NAT should not
 * share a bucket, and a credential is a stronger identity than a spoofable
 * `x-forwarded-for`. But only a credential that AUTHENTICATES earns a bucket of
 * its own. Keying on the header's shape let any caller mint a fresh bucket per
 * request with `X-BG-Session: bg_vfy_<64 random hex>`, which bypassed every
 * limit here (bg48 Q-11). So a session is resolved to the wallet it was issued
 * to (one bucket per wallet, however many sessions it holds), a sandbox key must
 * be live, and anything else — a well-formed but unknown credential included —
 * is charged to the caller's IP. A failed lookup also falls back to the IP.
 * Wallets and keys are hashed, never keyed in the clear.
 *
 * A session earns its own wallet bucket only if it PROVED a block. A read-scoped
 * session (`blocks: []`) is minted by `session/verify` for any wallet with no
 * on-chain check (20/min/IP), so honouring it here let one IP mint ~1,200 fresh
 * wallet buckets an hour and sail past every per-identity limit, including the
 * amplification guards like `inscriptions/scan` (bg48 Q-11 / bg51 R3). So a
 * read-scoped session is charged to the IP, exactly like an anonymous caller:
 * it carries no capability the IP bucket doesn't already cover.
 */
export async function rateLimitIdentity(req: RateLimitedRequest, opts: IdentityOptions = {}): Promise<string> {
  const headers = headersOf(req);

  const session = sessionTokenFromHeaders(headers);
  if (session) {
    const auth = await authenticateSession(session, {
      now: opts.now,
      ...(opts.lookupSession ? { lookup: opts.lookupSession } : {}),
    });
    if (auth.ok && auth.session && auth.session.verifiedBlocks.length > 0) {
      return `vfy:${fingerprint(auth.session.walletAddress)}`;
    }
  }

  const sandbox = sandboxKeyFromHeaders(headers);
  if (sandbox && (await isLiveSandboxKey(sandbox, { lookup: opts.lookupSandboxKey }))) {
    return `sbx:${fingerprint(sandbox)}`;
  }

  return `ip:${clientIpFrom({ headers })}`;
}

/**
 * A readable header bag for any request-ish value.
 *
 * This wrapper sits in front of 55 routes, so it must never itself be the reason
 * one of them 500s. A request without a usable header bag degrades to "no
 * headers" — the caller is then keyed by the anonymous fallback — rather than
 * throwing. Same fail-open posture as the limiter it wraps: the real auth gates
 * are elsewhere and fail closed.
 */
function headersOf(req: RateLimitedRequest): { get(name: string): string | null } {
  const get = req?.headers?.get;
  if (typeof get !== 'function') return { get: () => null };
  return { get: (name: string) => req.headers.get(name) };
}

/** Truncated SHA-256 of a credential — enough to key a bucket, useless if the table leaks. */
function fingerprint(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex').slice(0, 32);
}

/** Standard advertisement headers so callers can back off before being blocked. */
export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  return {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(Math.max(0, result.limit - result.count)),
    'X-RateLimit-Reset': String(Math.floor(result.resetAt / 1000)),
  };
}

export interface RateLimitOutcome {
  /** Non-null when the request must be short-circuited. */
  response: NextResponse | null;
  /** Headers to merge into the route's own response. */
  headers: Record<string, string>;
}

/**
 * Charge one request against `bucket` and decide whether it may proceed.
 *
 * @example
 * const rl = await enforceRateLimit(req, { bucket: 'stats' });
 * if (rl.response) return rl.response;
 * return success(data, 200, rl.headers);
 */
export async function enforceRateLimit(
  req: RateLimitedRequest,
  opts: RateLimitOptions
): Promise<RateLimitOutcome> {
  const limit = opts.limit ?? PUBLIC_READ_LIMIT;
  const windowMs = opts.windowMs ?? PUBLIC_READ_WINDOW_MS;

  const result = await rateLimitDurable(`${opts.bucket}:${await rateLimitIdentity(req, opts)}`, limit, windowMs, {
    now: opts.now,
    counter: opts.counter,
    fallback: opts.fallback,
  });

  const headers = rateLimitHeaders(result);

  if (!result.allowed) {
    // Name the limit that decided: the durable one, or the store-failure fallback.
    const shownWindowMs = result.degraded === 'fallback' ? FALLBACK_WINDOW_MS : windowMs;
    return {
      response: NextResponse.json(
        {
          success: false,
          error: `Rate limit exceeded — ${result.limit} requests per ${Math.round(shownWindowMs / 1000)}s. Retry in ${result.retryAfterSec}s.`,
          code: 'rate_limited',
        },
        {
          status: 429,
          headers: {
            ...headers,
            'Retry-After': String(result.retryAfterSec),
            'Cache-Control': 'no-store',
            // Anonymous and credentialed callers get separate buckets, so a
            // shared CDN must not serve one caller's 429 to another.
            Vary: 'Authorization, X-API-Key, X-BG-Session',
          },
        }
      ),
      headers,
    };
  }

  return { response: null, headers };
}
