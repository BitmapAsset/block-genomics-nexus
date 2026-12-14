/**
 * The limiter through the REAL Postgres counter (`prismaRateCounter`, no
 * injected `counter`): when `prisma.$queryRaw` rejects, a sensitive bucket gets
 * the in-memory fallback and a read bucket is allowed. Round 2, point 5.
 */

const queryRaw = jest.fn();
jest.mock('@/lib/prisma', () => ({
  __esModule: true,
  default: { $queryRaw: (...a: unknown[]) => queryRaw(...a) },
  prisma: { $queryRaw: (...a: unknown[]) => queryRaw(...a) },
}));

import { rateLimitDurable, createFallbackLimiter, resetRateLimitLogThrottleForTests } from '@/lib/rate-limit-db';

const T0 = 1_800_000_000_000;
let warn: jest.SpyInstance;

beforeEach(() => {
  queryRaw.mockReset();
  resetRateLimitLogThrottleForTests();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('prisma.$queryRaw rejects', () => {
  it('a sensitive bucket falls back: 10 pass, the 11th is refused with Retry-After', async () => {
    queryRaw.mockRejectedValue(new Error('relation "ApiRateLimit" does not exist'));
    const fallback = createFallbackLimiter();
    const seq = [];
    for (let i = 0; i < 11; i++) seq.push(await rateLimitDurable('session-start:203.0.113.60', 30, 60_000, { now: T0 + i, fallback }));
    expect(queryRaw).toHaveBeenCalledTimes(11); // not retryable: one try per call
    expect(seq.filter((r) => r.allowed)).toHaveLength(10);
    expect(seq[10]).toMatchObject({ allowed: false, degraded: 'fallback', limit: 10, retryAfterSec: 60 });
  });

  it('a sensitive bucket whose own limit is 3 per minute falls back to 3, not 10', async () => {
    queryRaw.mockRejectedValue(new Error('relation "ApiRateLimit" does not exist'));
    const fallback = createFallbackLimiter();
    const allowed = [];
    for (let i = 0; i < 5; i++) allowed.push((await rateLimitDurable('challenge:203.0.113.62', 3, 60_000, { now: T0, fallback })).allowed);
    expect(allowed).toEqual([true, true, true, false, false]);
  });

  it('a read bucket is allowed', async () => {
    queryRaw.mockRejectedValue(new Error('Connection terminated unexpectedly'));
    const fallback = createFallbackLimiter();
    for (let i = 0; i < 20; i++) {
      const r = await rateLimitDurable('v1-stats:ip:203.0.113.60', 5, 60_000, { now: T0, fallback });
      expect(r).toMatchObject({ allowed: true, degraded: 'open' });
    }
    expect(fallback.size()).toBe(0);
  });

  it('a P2010 serialization failure is retried once through the real counter', async () => {
    queryRaw
      .mockRejectedValueOnce(
        Object.assign(new Error('Raw query failed. Code: `40001`. Message: `could not serialize access`'), {
          code: 'P2010',
          meta: { code: '40001' },
        })
      )
      .mockResolvedValueOnce([{ count: 1 }]);
    const r = await rateLimitDurable('challenge:203.0.113.61', 30, 60_000, { now: T0, fallback: createFallbackLimiter() });
    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ allowed: true, count: 1, limit: 30 });
    expect(r.degraded).toBeUndefined();
  });
});
