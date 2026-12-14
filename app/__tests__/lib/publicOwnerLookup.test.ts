/**
 * Tests for src/lib/publicOwnerLookup.ts
 *
 * The contract that matters: a public page render must never wait on the ord
 * client's ~1 req/sec throttle, because a crawler walking distinct blocks would
 * otherwise serialise behind it. Unconfirmed-but-instant beats confirmed-in-55s.
 */

const mockGetInscriptionOwner = jest.fn();
const mockAfter = jest.fn();

jest.mock('@/lib/ownership-sync', () => ({
  getInscriptionOwner: (...a: unknown[]) => mockGetInscriptionOwner(...a),
}));

jest.mock('next/server', () => ({
  after: (...a: unknown[]) => mockAfter(...a),
}));

import {
  lookupOwnerForRender,
  __resetPublicOwnerLookup,
  __publicOwnerLookupStats,
} from '@/lib/publicOwnerLookup';

const INSCRIPTION = 'abc123i0';
const ALICE = 'bc1pseller0000000000000000000000000000000000';

/** Let the fire-and-forget warm settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  jest.clearAllMocks();
  mockAfter.mockReset();
  __resetPublicOwnerLookup();
  mockGetInscriptionOwner.mockResolvedValue(ALICE);
});

describe('lookupOwnerForRender()', () => {
  it('returns immediately as pending on a cold cache rather than awaiting the throttle', () => {
    const result = lookupOwnerForRender(INSCRIPTION);

    expect(result).toEqual({ address: null, pending: true });
  });

  it('serves the warmed answer on the next render', async () => {
    lookupOwnerForRender(INSCRIPTION);
    await settle();

    expect(lookupOwnerForRender(INSCRIPTION)).toMatchObject({ address: ALICE, pending: false });
  });

  it('dates a cached answer with the time it was cached, not the time it is read', async () => {
    const t0 = Date.UTC(2026, 10, 6, 12, 0, 0);
    const now = jest.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      lookupOwnerForRender(INSCRIPTION);
      await settle();
      now.mockReturnValue(t0 + 4 * 60_000);
      expect(lookupOwnerForRender(INSCRIPTION)).toEqual({
        address: ALICE,
        pending: false,
        checkedAt: new Date(t0).toISOString(),
      });
    } finally {
      now.mockRestore();
    }
  });

  it('a miss carries no time', () => {
    expect(lookupOwnerForRender(INSCRIPTION).checkedAt ?? null).toBeNull();
    expect(lookupOwnerForRender(null).checkedAt ?? null).toBeNull();
  });

  it('is not pending when there is no inscription — that is a known absence, not a wait', () => {
    expect(lookupOwnerForRender(null)).toEqual({ address: null, pending: false });
    expect(mockGetInscriptionOwner).not.toHaveBeenCalled();
  });

  it('warms a given inscription once even under a burst of concurrent renders', async () => {
    for (let i = 0; i < 25; i++) lookupOwnerForRender(INSCRIPTION);
    await settle();

    expect(mockGetInscriptionOwner).toHaveBeenCalledTimes(1);
  });

  it('caps pending warms so a crawler burst cannot queue work that outlives it', () => {
    // Never resolves — every warm stays in flight.
    mockGetInscriptionOwner.mockReturnValue(new Promise(() => {}));

    for (let i = 0; i < 200; i++) lookupOwnerForRender(`inscription-${i}i0`);

    expect(__publicOwnerLookupStats().pending).toBeLessThanOrEqual(16);
    expect(mockGetInscriptionOwner.mock.calls.length).toBeLessThanOrEqual(16);
  });

  it('does not cache a failed warm as "no owner"', async () => {
    mockGetInscriptionOwner.mockRejectedValue(new Error('ord exploded'));

    lookupOwnerForRender(INSCRIPTION);
    await settle();

    // Still a miss, so the next render retries instead of showing the block as
    // unowned for the rest of the TTL.
    expect(lookupOwnerForRender(INSCRIPTION)).toEqual({ address: null, pending: true });
  });

  it('caches a genuine "no owner" answer', async () => {
    mockGetInscriptionOwner.mockResolvedValue(null);

    lookupOwnerForRender(INSCRIPTION);
    await settle();

    expect(lookupOwnerForRender(INSCRIPTION)).toMatchObject({ address: null, pending: false });
  });

  it('never rejects when the underlying lookup throws synchronously', () => {
    mockGetInscriptionOwner.mockImplementation(() => {
      throw new Error('sync boom');
    });

    expect(() => lookupOwnerForRender(INSCRIPTION)).not.toThrow();
  });

  it('serves a cached null inside 30 s and re-warms after 30 s', async () => {
    const t0 = Date.UTC(2026, 10, 6, 12, 0, 0);
    const now = jest.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      mockGetInscriptionOwner.mockResolvedValueOnce(null);

      lookupOwnerForRender(INSCRIPTION);
      await settle();
      expect(mockGetInscriptionOwner).toHaveBeenCalledTimes(1);

      // Inside 30 s: served from cache as null (pending false), no re-warm.
      now.mockReturnValue(t0 + 29_000);
      expect(lookupOwnerForRender(INSCRIPTION)).toEqual({
        address: null,
        pending: false,
        checkedAt: new Date(t0).toISOString(),
      });
      expect(mockGetInscriptionOwner).toHaveBeenCalledTimes(1);

      // Past 30 s: expires and triggers a non-blocking re-warm.
      mockGetInscriptionOwner.mockResolvedValueOnce(ALICE);
      now.mockReturnValue(t0 + 30_001);
      expect(lookupOwnerForRender(INSCRIPTION)).toEqual({ address: null, pending: true });
      await settle();

      expect(mockGetInscriptionOwner).toHaveBeenCalledTimes(2);
      expect(lookupOwnerForRender(INSCRIPTION)).toEqual({
        address: ALICE,
        pending: false,
        checkedAt: new Date(t0 + 30_001).toISOString(),
      });
    } finally {
      now.mockRestore();
    }
  });

  it('keeps a cached holder fresh for 5 minutes and re-warms once it expires', async () => {
    const t0 = Date.UTC(2026, 10, 6, 12, 0, 0);
    const now = jest.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      lookupOwnerForRender(INSCRIPTION);
      await settle();
      expect(mockGetInscriptionOwner).toHaveBeenCalledTimes(1);

      // Well past 30 s, still inside 5 minutes: served from cache without re-warming.
      now.mockReturnValue(t0 + 4 * 60_000 + 59_000);
      expect(lookupOwnerForRender(INSCRIPTION)).toEqual({
        address: ALICE,
        pending: false,
        checkedAt: new Date(t0).toISOString(),
      });
      expect(mockGetInscriptionOwner).toHaveBeenCalledTimes(1);

      // Past 5 minutes: expires and triggers a re-warm.
      now.mockReturnValue(t0 + 5 * 60_000 + 1);
      expect(lookupOwnerForRender(INSCRIPTION)).toEqual({ address: null, pending: true });
      await settle();
      expect(mockGetInscriptionOwner).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('registers the background warm with next/server after() without awaiting it', async () => {
    let release!: (address: string | null) => void;
    mockGetInscriptionOwner.mockReturnValue(
      new Promise<string | null>((resolve) => {
        release = resolve;
      }),
    );

    expect(lookupOwnerForRender(INSCRIPTION)).toEqual({ address: null, pending: true });
    await settle();

    expect(mockAfter).toHaveBeenCalledTimes(1);
    const keepAliveTask = mockAfter.mock.calls[0][0] as () => Promise<unknown>;
    expect(typeof keepAliveTask).toBe('function');

    let finished = false;
    const afterWork = keepAliveTask().then((value) => {
      finished = true;
      return value;
    });
    await settle();
    expect(finished).toBe(false);

    release(ALICE);
    expect(await afterWork).toBeUndefined();
    expect(finished).toBe(true);
    expect(lookupOwnerForRender(INSCRIPTION)).toMatchObject({ address: ALICE, pending: false });
  });

  it('does not throw when next/server after() throws outside a request scope', async () => {
    mockAfter.mockImplementation(() => {
      throw new Error('`after` was called outside a request scope');
    });

    expect(() => lookupOwnerForRender(INSCRIPTION)).not.toThrow();
    await settle();

    expect(mockAfter).toHaveBeenCalledTimes(1);
    expect(lookupOwnerForRender(INSCRIPTION)).toMatchObject({ address: ALICE, pending: false });
  });
});
