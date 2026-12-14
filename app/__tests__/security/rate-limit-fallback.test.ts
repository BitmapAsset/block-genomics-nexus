/**
 * The durable limiter when its store fails (lib/rate-limit-db.ts, M2).
 *
 * Before: any store error allowed the request on every bucket ("fail-open"), so
 * a locked or missing limiter table left the sign-in and challenge paths with no
 * limit at all. Now: a lock / serialization error is retried once; if the store
 * still fails, the sensitive buckets get a small in-memory limit per instance
 * (FALLBACK_LIMIT per minute per key) and answer 429 like the durable limiter;
 * read buckets still allow. Never a 5xx. All on a fake clock, no real waiting.
 */

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {}, prisma: {} }));

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number; headers?: Record<string, string> }) => ({
      body,
      status: init?.status ?? 200,
      headers: new Map(Object.entries(init?.headers ?? {})),
    }),
  },
}));

import {
  rateLimitDurable,
  createFallbackLimiter,
  isRetryableLimiterError,
  bucketOf,
  resetRateLimitLogThrottleForTests,
  SENSITIVE_RATE_LIMIT_BUCKETS,
  FALLBACK_LIMIT,
  FALLBACK_MAX_KEYS,
  FALLBACK_LOG_INTERVAL_MS,
  fallbackLimitFor,
  type RateCounter,
} from '@/lib/rate-limit-db';
import { enforceRateLimit, AUTH_VERIFY_LIMIT } from '@/lib/api-rate-limit';

const WINDOW = 60_000;
const T0 = 1_800_000_000_000; // a window start: 1_800_000_000_000 % 60_000 === 0

/** Mirrors the SQL upsert (new window -> 1, else +1). */
function memoryCounter(): RateCounter & { calls: number } {
  const state = new Map<string, { windowStart: number; count: number }>();
  const c = {
    calls: 0,
    async hit(key: string, windowStart: number) {
      c.calls += 1;
      const cur = state.get(key);
      if (!cur || cur.windowStart !== windowStart) {
        state.set(key, { windowStart, count: 1 });
        return 1;
      }
      cur.count += 1;
      return cur.count;
    },
  };
  return c;
}

/** A Postgres serialization failure as Prisma reports a failed raw query. */
function serializationError(): Error {
  return Object.assign(new Error('Raw query failed. Code: `40001`. Message: `could not serialize access`'), {
    code: 'P2010',
    meta: { code: '40001' },
  });
}

/** Fails the first `n` calls with `err()`, then behaves like memoryCounter. */
function failingFirst(n: number, err: () => unknown): RateCounter & { calls: number } {
  const inner = memoryCounter();
  const c = {
    calls: 0,
    async hit(key: string, windowStart: number, windowMs: number) {
      c.calls += 1;
      if (c.calls <= n) throw err();
      return inner.hit(key, windowStart, windowMs);
    },
  };
  return c;
}

const alwaysThrows = (msg = 'relation "ApiRateLimit" does not exist'): RateCounter & { calls: number } => {
  const c = {
    calls: 0,
    async hit(): Promise<number> {
      c.calls += 1;
      throw new Error(msg);
    },
  };
  return c;
};

const ipReq = (ip: string) => ({ headers: { get: (n: string) => (n === 'x-forwarded-for' ? ip : null) } });

let warn: jest.SpyInstance;
beforeEach(() => {
  resetRateLimitLogThrottleForTests();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('durable store healthy', () => {
  it('decides exactly as before on a sensitive bucket (limit, count, no degraded flag)', async () => {
    const counter = memoryCounter();
    const seq = [];
    for (let i = 0; i < 32; i++) seq.push(await rateLimitDurable('challenge:203.0.113.9', 30, WINDOW, { now: T0, counter }));
    expect(seq.filter((r) => r.allowed)).toHaveLength(30);
    expect(seq[30]).toMatchObject({ allowed: false, count: 31, limit: 30 });
    expect(seq.every((r) => r.degraded === undefined)).toBe(true);
    expect(counter.calls).toBe(32);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('store throws once, then works', () => {
  it('retries a serialization failure once and uses the durable answer', async () => {
    const counter = failingFirst(1, serializationError);
    const r = await rateLimitDurable('session-start:203.0.113.9', 30, WINDOW, { now: T0, counter });
    expect(counter.calls).toBe(2);
    expect(r).toMatchObject({ allowed: true, count: 1, limit: 30 });
    expect(r.degraded).toBeUndefined();
  });

  it('retries a lock timeout (55P03) and a deadlock (40P01) too', async () => {
    for (const code of ['55P03', '40P01']) {
      const counter = failingFirst(1, () => Object.assign(new Error('x'), { code: 'P2010', meta: { code } }));
      const r = await rateLimitDurable('challenge:198.51.100.1', 30, WINDOW, { now: T0, counter });
      expect(counter.calls).toBe(2);
      expect(r.degraded).toBeUndefined();
    }
  });

  it('does not retry an error that is not a lock or serialization failure', async () => {
    const counter = failingFirst(1, () => new Error('Timed out fetching a new connection from the connection pool'));
    const r = await rateLimitDurable('challenge:198.51.100.2', 30, WINDOW, { now: T0, counter, fallback: createFallbackLimiter() });
    expect(counter.calls).toBe(1);
    expect(r.degraded).toBe('fallback');
  });
});

describe('store keeps throwing on a sensitive bucket', () => {
  it('lets the first 10 calls in a minute through and refuses the 11th, with Retry-After', async () => {
    const counter = alwaysThrows();
    const fallback = createFallbackLimiter();
    const seq = [];
    for (let i = 0; i < FALLBACK_LIMIT + 1; i++) {
      seq.push(await rateLimitDurable('session-verify:203.0.113.9', 20, WINDOW, { now: T0 + 1_000 + i, counter, fallback }));
    }
    expect(FALLBACK_LIMIT).toBe(10);
    expect(seq.slice(0, 10).every((r) => r.allowed)).toBe(true);
    expect(seq[10]).toMatchObject({ allowed: false, count: 11, limit: FALLBACK_LIMIT, degraded: 'fallback' });
    expect(seq[10].retryAfterSec).toBe(59);
    // A new minute opens a new window.
    const later = await rateLimitDurable('session-verify:203.0.113.9', 20, WINDOW, { now: T0 + WINDOW, counter, fallback });
    expect(later).toMatchObject({ allowed: true, count: 1 });
    // Another caller has its own window.
    const other = await rateLimitDurable('session-verify:198.51.100.3', 20, WINDOW, { now: T0 + 2_000, counter, fallback });
    expect(other.allowed).toBe(true);
  });

  it('answers a 429 with Retry-After through enforceRateLimit, never a 5xx (wallet sign-in)', async () => {
    const counter = alwaysThrows();
    const fallback = createFallbackLimiter();
    const statuses: number[] = [];
    type Refusal = { status: number; body: { success: boolean; code: string; error: string }; headers: Map<string, string> };
    let last: Refusal | null = null;
    for (let i = 0; i < 11; i++) {
      const rl = await enforceRateLimit(ipReq('203.0.113.50'), {
        bucket: 'v1-auth-verify-post',
        limit: AUTH_VERIFY_LIMIT,
        now: T0 + 5_000,
        counter,
        fallback,
      });
      statuses.push(rl.response ? rl.response.status : 200);
      last = rl.response as unknown as Refusal | null;
    }
    expect(statuses).toEqual([...Array(10).fill(200), 429]);
    expect(last).not.toBeNull();
    const refused = last as unknown as Refusal;
    expect(refused.headers.get('Retry-After')).toBe('55');
    expect(refused.body).toMatchObject({ success: false, code: 'rate_limited' });
    expect(refused.body.error).toContain(`${FALLBACK_LIMIT} requests per 60s`);
  });

  it('applies to every bucket on the exported list', async () => {
    expect(SENSITIVE_RATE_LIMIT_BUCKETS).toEqual(
      expect.arrayContaining(['challenge', 'session-start', 'session-verify', 'v1-auth-verify-post'])
    );
    for (const bucket of SENSITIVE_RATE_LIMIT_BUCKETS) {
      const fallback = createFallbackLimiter();
      const counter = alwaysThrows();
      let allowed = 0;
      for (let i = 0; i < 15; i++) {
        if ((await rateLimitDurable(`${bucket}:ip:192.0.2.1`, 1_000, WINDOW, { now: T0, counter, fallback })).allowed) allowed++;
      }
      expect({ bucket, allowed }).toEqual({ bucket, allowed: FALLBACK_LIMIT });
    }
  });
});

describe('store keeps throwing on a read bucket', () => {
  it('allows every call, as before', async () => {
    const counter = alwaysThrows();
    const fallback = createFallbackLimiter();
    for (const key of ['v1-stats:ip:192.0.2.1', 'v1-auth-verify:ip:192.0.2.1', 'upstream:mempool-summary:global']) {
      for (let i = 0; i < 50; i++) {
        const r = await rateLimitDurable(key, 5, WINDOW, { now: T0, counter, fallback });
        expect(r).toMatchObject({ allowed: true, count: 0, degraded: 'open' });
      }
    }
    expect(fallback.size()).toBe(0);
  });
});

describe('fallback map', () => {
  it('stays bounded under 10,000 distinct keys', async () => {
    const counter = alwaysThrows();
    const fallback = createFallbackLimiter();
    for (let i = 0; i < 10_000; i++) {
      await rateLimitDurable(`challenge:10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, 30, WINDOW, {
        now: T0 + i,
        counter,
        fallback,
      });
      expect(fallback.size()).toBeLessThanOrEqual(FALLBACK_MAX_KEYS);
    }
    expect(fallback.size()).toBe(FALLBACK_MAX_KEYS);
  });

  it('evicts the oldest key first', () => {
    const fb = createFallbackLimiter({ maxKeys: 3 });
    for (const k of ['a', 'b', 'c']) fb.hit(k, T0);
    fb.hit('a', T0); // same window: a keeps its place, count 2
    fb.hit('d', T0); // full: a, the oldest opened, goes
    expect(fb.size()).toBe(3);
    expect(fb.hit('a', T0).count).toBe(1);
  });
});

describe('logging', () => {
  it('writes one structured warning per bucket per interval, with the bucket and no key', async () => {
    const counter = alwaysThrows('connect ECONNREFUSED');
    const fallback = createFallbackLimiter();
    for (let i = 0; i < 100; i++) {
      await rateLimitDurable('challenge:203.0.113.77', 30, WINDOW, { now: T0 + i, counter, fallback });
      await rateLimitDurable('v1-stats:ip:203.0.113.77', 120, WINDOW, { now: T0 + i, counter, fallback });
    }
    expect(warn).toHaveBeenCalledTimes(2);
    const lines = warn.mock.calls.map((c) => JSON.parse(c[1]));
    expect(lines).toEqual([
      expect.objectContaining({ event: 'rate_limit_store_error', bucket: 'challenge', mode: 'fallback', retried: false }),
      expect.objectContaining({ event: 'rate_limit_store_error', bucket: 'v1-stats', mode: 'open' }),
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('203.0.113.77');

    await rateLimitDurable('challenge:203.0.113.77', 30, WINDOW, { now: T0 + FALLBACK_LOG_INTERVAL_MS, counter, fallback });
    expect(warn).toHaveBeenCalledTimes(3);
    expect(JSON.parse(warn.mock.calls[2][1])).toMatchObject({ bucket: 'challenge', suppressedSinceLastLog: 99 });
  });

  it('says retried: true when the retry failed too', async () => {
    const counter: RateCounter = { hit: async () => { throw serializationError(); } };
    await rateLimitDurable('challenge:192.0.2.9', 30, WINDOW, { now: T0, counter, fallback: createFallbackLimiter() });
    expect(JSON.parse(warn.mock.calls[0][1])).toMatchObject({ retried: true, mode: 'fallback' });
  });
});

describe('helpers', () => {
  it('bucketOf takes the part before the first colon', () => {
    expect(bucketOf('challenge:1.2.3.4')).toBe('challenge');
    expect(bucketOf('v1-auth-verify-post:ip:1.2.3.4')).toBe('v1-auth-verify-post');
    expect(bucketOf('nocolon')).toBe('nocolon');
  });

  it('isRetryableLimiterError knows lock and serialization failures only', () => {
    expect(isRetryableLimiterError(serializationError())).toBe(true);
    expect(isRetryableLimiterError({ code: 'P2034' })).toBe(true);
    expect(isRetryableLimiterError({ code: '55P03' })).toBe(true);
    expect(isRetryableLimiterError(new Error('canceling statement due to lock timeout'))).toBe(true);
    expect(isRetryableLimiterError(new Error('deadlock detected'))).toBe(true);
    expect(isRetryableLimiterError({ code: 'P2024', message: 'Timed out fetching a new connection' })).toBe(false);
    expect(isRetryableLimiterError(new Error('relation "ApiRateLimit" does not exist'))).toBe(false);
    expect(isRetryableLimiterError(null)).toBe(false);
    expect(isRetryableLimiterError('40001')).toBe(false);
  });
});

// ── Round 2 ────────────────────────────────────────────────────────────

describe('never throws, whatever the store throws (round 2, point 1)', () => {
  const oddValues: Array<[string, () => unknown]> = [
    ['a null-prototype object', () => Object.create(null)],
    ['an object whose toString throws', () => ({ toString: () => { throw new Error('boom'); } })],
    ['an Error whose message is not a string', () => Object.assign(new Error('x'), { message: 40001 })],
    ['an Error whose message getter throws', () => Object.defineProperty(new Error('x'), 'message', { get: () => { throw new Error('getter'); } })],
    ['a Proxy whose every trap throws', () => new Proxy({}, { get: () => { throw new Error('trap'); }, getPrototypeOf: () => { throw new Error('trap'); } })],
  ];
  for (const [label, make] of oddValues) {
    for (const key of ['challenge:192.0.2.40', 'v1-stats:ip:192.0.2.40']) {
      it(`resolves when the store throws ${label} (${bucketOf(key)})`, async () => {
        const counter: RateCounter = { hit: async () => { throw make(); } };
        const r = await rateLimitDurable(key, 30, WINDOW, { now: T0, counter, fallback: createFallbackLimiter() });
        expect(r.allowed).toBe(true);
        expect(r.degraded).toBe(key.startsWith('challenge') ? 'fallback' : 'open');
        expect(warn).toHaveBeenCalledTimes(1);
        expect(typeof JSON.parse(warn.mock.calls[0][1]).error).toBe('string');
      });
    }
  }
});

describe('retry matches the SQLSTATE only where Postgres or Prisma put it (round 2, point 4)', () => {
  it('does not retry an unrelated error that happens to contain 40001', async () => {
    for (const msg of ['connect ECONNREFUSED 10.0.0.5:40001', 'order 40001 not found', 'upstream answered 40P01 55P03']) {
      expect(isRetryableLimiterError(new Error(msg))).toBe(false);
      const counter = failingFirst(1, () => new Error(msg));
      await rateLimitDurable('challenge:192.0.2.41', 30, WINDOW, { now: T0, counter, fallback: createFallbackLimiter() });
      expect(counter.calls).toBe(1);
    }
  });

  it('retries the message in the exact form Prisma prints, and the driver adapter code', () => {
    // Template from @prisma/client 6.19.3 runtime/client.js (see RAW_QUERY_SQLSTATE).
    const printed = 'Invalid `prisma.$queryRaw()` invocation:\n\n\nRaw query failed. Code: `40001`. Message: `could not serialize access due to concurrent update`';
    expect(isRetryableLimiterError(new Error(printed))).toBe(true);
    expect(isRetryableLimiterError({ code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '40P01' } } } })).toBe(true);
    expect(isRetryableLimiterError({ code: 'P2010', meta: { code: '55P03' } })).toBe(true);
    expect(isRetryableLimiterError(new Error('Raw query failed. Code: `23505`. Message: `duplicate key`'))).toBe(false);
  });
});

describe('fallback never allows more than the bucket itself (round 2, point 7)', () => {
  it('uses the lower of 10 per minute and the durable rate per minute', () => {
    expect(fallbackLimitFor(30, 60_000)).toBe(10); // challenge, session-start
    expect(fallbackLimitFor(20, 60_000)).toBe(10); // session-verify, v1-auth-verify-post
    expect(fallbackLimitFor(3, 60_000)).toBe(3);
    expect(fallbackLimitFor(12, 120_000)).toBe(6);
    expect(fallbackLimitFor(5, 3_600_000)).toBe(1); // still one a minute, not none
    expect(fallbackLimitFor(0, 60_000)).toBe(0);
  });

  it('refuses the 4th call in a minute for a sensitive bucket limited to 3 per minute', async () => {
    const counter = alwaysThrows();
    const fallback = createFallbackLimiter();
    const seq = [];
    for (let i = 0; i < 4; i++) seq.push(await rateLimitDurable('challenge:192.0.2.42', 3, WINDOW, { now: T0 + i, counter, fallback }));
    expect(seq.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(seq[3]).toMatchObject({ limit: 3, degraded: 'fallback' });
  });
});
