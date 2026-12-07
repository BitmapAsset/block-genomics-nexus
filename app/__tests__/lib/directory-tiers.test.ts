/**
 * The Directory's tier buttons summed to 5 while All said 9, because
 * agents whose live tier resolves to 0 were in no bucket. Made-up data below.
 */
import { tierCounts, toDirectoryTier, TIER_LABEL } from '@/lib/directory-tiers';

it('every agent lands in its exact bucket, so the buckets sum to all', () => {
  const agents = [0, 1, 1, 1, 2, 2, 3, 0, null, 7, -1].map((tier) => ({ tier }));
  const c = tierCounts(agents);
  expect(c).toEqual({ all: 11, 0: 5, 1: 3, 2: 2, 3: 1 });
  expect(c[0] + c[1] + c[2] + c[3]).toBe(c.all);
});

it('maps 1, 2, 3 to themselves and everything else to 0', () => {
  expect(toDirectoryTier(1)).toBe(1);
  expect(toDirectoryTier(2)).toBe(2);
  expect(toDirectoryTier(3)).toBe(3);
  for (const t of [undefined, null, 0, 4, 7, -1, '1', Number.NaN]) {
    expect(toDirectoryTier(t)).toBe(0);
  }
  const c = tierCounts([{ tier: undefined }, { tier: 7 }, { tier: 2 }, { tier: 3 }]);
  expect(c).toEqual({ all: 4, 0: 2, 1: 0, 2: 1, 3: 1 });
});

it('labels tier 0 as no current tier, not as unverified (they are verified)', () => {
  expect(TIER_LABEL[0]).toBe('No current tier');
  expect(TIER_LABEL[1]).toBe('Block Owner');
  expect(TIER_LABEL[2]).toBe('Parcel Owner');
  expect(TIER_LABEL[3]).toBe('Delegated');
});
