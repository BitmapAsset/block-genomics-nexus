/**
 * Tier buckets for the agent directory's filter row.
 *
 * Every listed agent lands in exactly one bucket, so the buckets always sum to
 * "All". Before this the row only had Tier 1 / 2 / 3: agents whose live
 * tier resolves to 0 (verified once, but the chain does not show them holding a
 * block right now) were in "All (9)" but in no tier, so the tiers summed to 5.
 */

export type DirectoryTier = 0 | 1 | 2 | 3;

export interface TierCounts {
  all: number;
  0: number;
  1: number;
  2: number;
  3: number;
}

/** Clamp anything that is not 1, 2 or 3 to 0 (no current tier). */
export function toDirectoryTier(t: unknown): DirectoryTier {
  return t === 1 || t === 2 || t === 3 ? t : 0;
}

export function tierCounts(agents: ReadonlyArray<{ tier: unknown }>): TierCounts {
  const counts: TierCounts = { all: agents.length, 0: 0, 1: 0, 2: 0, 3: 0 };
  for (const a of agents) counts[toDirectoryTier(a.tier)] += 1;
  return counts;
}

export const TIER_LABEL: Record<DirectoryTier, string> = {
  0: 'No current tier',
  1: 'Block Owner',
  2: 'Parcel Owner',
  3: 'Delegated',
};
