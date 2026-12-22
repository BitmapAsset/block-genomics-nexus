/**
 * Review 2026-12-14, finding 3: can the block page's deed chip read "verified" without a fresh
 * two-host agreement? Each case runs through the
 * real functions: owner-freshness (observations, availability, invalidation), publicOwnerLookup
 * (render cache), resolveDeedOwnership and deedStatus. Only the network answers are mocked
 * (ord and the Esplora sat tracker) and the clock is fixed.
 *   (a) after invalidateInscriptionOwner the render cache must not keep serving the old holder;
 *   (b) a failed check at the same time as the held answer is not superseded, and failed sources
 *       are never carried beside chain 'ok';
 *   (c) a missing check time is not fresh.
 */

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('next/server', () => ({ after: jest.fn() }));

const mockOrd = jest.fn();
const mockTrace = jest.fn();
jest.mock('@/lib/onchain/ord', () => ({
  ...jest.requireActual('@/lib/onchain/ord'),
  getInscriptionOwner: (...a: unknown[]) => mockOrd(...a),
}));
jest.mock('@/lib/onchain/sat-tracker', () => ({
  ...jest.requireActual('@/lib/onchain/sat-tracker'),
  isSatTrackerEnabled: () => true,
  traceEachProvider: (...a: unknown[]) => mockTrace(...a),
  forgetLocations: () => undefined,
}));

import {
  getOwnerAvailability,
  invalidateInscriptionOwner,
  onInscriptionOwnerInvalidated,
  resolveInscriptionOwnerWithReason,
  __resetOwnerObservations,
} from '@/lib/onchain/owner-freshness';
import { lookupOwnerForRender, __resetPublicOwnerLookup } from '@/lib/publicOwnerLookup';
import { resolveDeedOwnership } from '@/lib/blockPageData';
import { deedStatus, isFreshAgreement } from '@/app/(site)/block/[height]/deed-status';
import type { CanonicalDeed } from '@/lib/onchain/deed';

const T0 = Date.UTC(2026, 11, 14, 12, 0, 0);
const ID = '314c9f1602a18b54feecc0eca8e5724eea938b57f53df1921743dfb5b5152de5i0';
const HOLDER = 'bc1pold0wner000000000000000000000000000000000000000000000000001';
const SP = `${'ab'.repeat(32)}:1:0`;
const BUYER = 'bc1pstranger000000000000000000000000000000000';
const TWO = ['esplora:mempool.space', 'esplora:blockstream.info'];
const MIN = 60_000;
const canonical: CanonicalDeed = {
  height: 720143,
  inscriptionId: ID,
  ruleId: 'test-rule',
  verdict: 'canonical',
  resolvedAt: new Date(T0).toISOString(),
  source: 'pin',
};
const record = { ownerAddress: HOLDER, inscriptionId: ID };
const ok = (host: string) => ({ source: `esplora:${host}`, host: `https://${host}/api`, state: 'ok', address: HOLDER, satpoint: SP });
const none = (host: string) => ({ source: `esplora:${host}`, host: `https://${host}/api`, state: 'none', reason: 'down' });

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

function agreeing() {
  mockOrd.mockResolvedValue(null);
  mockTrace.mockResolvedValue([ok('mempool.space'), ok('blockstream.info')]);
}
function oneSource() {
  mockOrd.mockResolvedValue(null);
  mockTrace.mockResolvedValue([ok('mempool.space'), none('blockstream.info')]);
}

/** Warm the render cache the way a page render does, and return the page's view. */
async function warm() {
  lookupOwnerForRender(ID);
  await settle();
}
const pageView = () => resolveDeedOwnership(record, canonical, lookupOwnerForRender, getOwnerAvailability);

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask', 'setInterval'] });
  jest.setSystemTime(T0);
  __resetOwnerObservations();
  __resetPublicOwnerLookup();
  mockOrd.mockReset();
  mockTrace.mockReset();
});
afterEach(() => jest.useRealTimers());

it('baseline: a fresh two-host agreement is verified', async () => {
  agreeing();
  await warm();
  const o = pageView();
  expect(o.onChainOwner).toBe(HOLDER);
  expect(deedStatus(o, T0).key).toBe('verified');
});

it('(a) after invalidation on this server instance, its rendered holder is dropped', async () => {
  agreeing();
  await warm();
  invalidateInscriptionOwner(ID);
  const o = pageView();
  expect(o.onChainOwner).toBeNull();
  expect(deedStatus(o, T0).key).not.toBe('verified');
});

it('(b) a failed check at the same time as the held answer is not superseded', async () => {
  agreeing();
  await warm();
  oneSource();
  await resolveInscriptionOwnerWithReason(ID, 'auth');
  expect(getOwnerAvailability(ID).checkedAt).toBe(new Date(T0).toISOString());
  const o = pageView();
  expect(o.onChainOwner).toBeNull();
  expect(o.availability?.chain).not.toBe('ok');
  expect(deedStatus(o, T0).key).not.toBe('verified');
});

it('(b) a superseded failure never carries its sources beside chain ok', () => {
  const failedSources = ['esplora:mempool.space', 'esplora:blockstream.info'];
  const o = resolveDeedOwnership(
    record,
    canonical,
    () => ({ address: HOLDER, pending: false, checkedAt: new Date(T0).toISOString() }),
    () => ({
      chain: 'unavailable',
      checkedAt: new Date(T0 - 1000).toISOString(),
      lastVerifiedAt: new Date(T0 - 60_000).toISOString(),
      unavailableSince: new Date(T0 - 1000).toISOString(),
      quorumReason: 'one_source',
      lastVerifiedOwner: HOLDER,
      sources: failedSources,
    }),
  );
  expect(o.availability?.chain).toBe('ok');
  expect(o.availability?.sources ?? []).not.toEqual(failedSources);
  expect(deedStatus(o, T0).key).not.toBe('verified');
});

it('(c) a holder with no check time is not fresh', () => {
  const o = resolveDeedOwnership(
    record,
    canonical,
    () => ({ address: HOLDER, pending: false }),
    () => ({
      chain: 'ok',
      checkedAt: null,
      lastVerifiedAt: null,
      unavailableSince: null,
      quorumReason: 'agreed',
      lastVerifiedOwner: HOLDER,
      sources: ['esplora:mempool.space', 'esplora:blockstream.info'],
    }),
  );
  expect(o.deed?.checkedAt).toBeNull();
  expect(deedStatus(o, T0).key).not.toBe('verified');
});

// Review 2 (holder rule), point 1: the page prints deed.checkedAt only, so a fresh lastVerifiedAt must not stand in.
it('(c) no holder check time beside a fresh lastVerifiedAt is still not verified', () => {
  const fresh = new Date(T0 - MIN).toISOString();
  const o = resolveDeedOwnership(
    record,
    canonical,
    () => ({ address: HOLDER, pending: false }),
    () => ({ chain: 'ok', checkedAt: fresh, lastVerifiedAt: fresh, unavailableSince: null, quorumReason: 'agreed', lastVerifiedOwner: HOLDER, sources: TWO }),
  );
  expect(o.deed?.checkedAt).toBeNull();
  expect(isFreshAgreement(o, T0)).toBe(false);
  expect(deedStatus(o, T0).key).not.toBe('verified');
});

// Review 2, point 2: a display read can serve an observation up to 5 min old; the holder is dated by that check.
it('a holder served from the display cache is dated by its check, and stops being fresh on time', async () => {
  agreeing();
  await resolveInscriptionOwnerWithReason(ID, 'display'); // the check, at T0
  jest.setSystemTime(T0 + 4 * MIN);
  __resetPublicOwnerLookup(); // render cache cold, display cache still warm
  mockTrace.mockClear();
  await warm();
  expect(mockTrace).not.toHaveBeenCalled(); // served from the display cache, no new check
  expect(lookupOwnerForRender(ID).checkedAt).toBe(new Date(T0).toISOString());
  const o = pageView();
  expect(deedStatus(o, T0 + 4 * MIN).badge).toBe('Verified on Bitcoin · 4 min ago');
  expect(deedStatus(o, T0 + 15 * MIN - 1000).key).toBe('verified');
  expect(deedStatus(o, T0 + 15 * MIN + 1000).key).toBe('stale');
  // The rendered entry ends 5 min after the check, not 5 min after the cache write.
  jest.setSystemTime(T0 + 5 * MIN + 1000);
  expect(lookupOwnerForRender(ID).pending).toBe(true);
});

// Review 2, point 3: a module evaluated twice (dev hot reload) replaces its listener.
it('a listener registered twice under one key is called once', () => {
  const fn = jest.fn();
  onInscriptionOwnerInvalidated('holder-freshness-r2.test', fn);
  onInscriptionOwnerInvalidated('holder-freshness-r2.test', fn);
  invalidateInscriptionOwner(ID);
  expect(fn).toHaveBeenCalledTimes(1);
  expect(fn).toHaveBeenCalledWith(ID);
});

// Review 2, point 4: invalidation reaches this server instance only. Another instance that has not heard of the
// transfer keeps the earlier holder (fresh two-host agreement) while the record already names the buyer.
it('another instance after a transfer shows the earlier holder as record catching up, neutral, never green', () => {
  const at = new Date(T0 - MIN).toISOString();
  const o = resolveDeedOwnership(
    { ownerAddress: BUYER, inscriptionId: ID },
    canonical,
    () => ({ address: HOLDER, pending: false, checkedAt: at }),
    () => ({ chain: 'ok', checkedAt: at, lastVerifiedAt: at, unavailableSince: null, quorumReason: 'agreed', lastVerifiedOwner: HOLDER, sources: TWO }),
  );
  const s = deedStatus(o, T0);
  expect(s.key).toBe('registry-behind');
  expect(s.tone).toBe('neutral');
  expect(s.badge).toBe('Holder on Bitcoin · record catching up');
  expect(isFreshAgreement(o, T0)).toBe(false);
});
