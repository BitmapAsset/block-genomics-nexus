/**
 * Review 2026-12-14, finding 3: can the deed chip (block page) or the proof page's holder row read
 * "verified" / "Two sources agree" without a fresh two-host agreement? Each case runs through the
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
  resolveInscriptionOwnerWithReason,
  __resetOwnerObservations,
} from '@/lib/onchain/owner-freshness';
import { lookupOwnerForRender, __resetPublicOwnerLookup } from '@/lib/publicOwnerLookup';
import { resolveDeedOwnership } from '@/lib/blockPageData';
import { deedStatus } from '@/app/(site)/block/[height]/deed-status';
import type { CanonicalDeed } from '@/lib/onchain/deed';

const T0 = Date.UTC(2026, 11, 14, 12, 0, 0);
const ID = '314c9f1602a18b54feecc0eca8e5724eea938b57f53df1921743dfb5b5152de5i0';
const HOLDER = 'bc1pold0wner000000000000000000000000000000000000000000000000001';
const SP = `${'ab'.repeat(32)}:1:0`;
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

it('(a) after invalidation the old holder is not served as agreed', async () => {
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
