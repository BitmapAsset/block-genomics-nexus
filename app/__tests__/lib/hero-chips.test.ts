/**
 * Pure unit tests for `deedChipView` and `guardianChipView` (hero-chips.ts).
 *
 * Covers the DESIGN-N2 Q6 amber outage/dispute states, freshness enforcement
 * against DEED_FRESH_MS (15 min; never greener than /api/v1/ownership/verify on a failed check), and
 * case-insensitive "Guardian Guardian" prefix deduplication.
 */

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {} }));

import { deedChipView, guardianChipView } from '@/app/(site)/block/[height]/hero-chips';
import { DEED_FRESH_MS, deedStatus } from '@/app/(site)/block/[height]/deed-status';
import { resolveDeedOwnership, type BlockOwnership } from '@/lib/blockPageData';
import type { CanonicalDeed } from '@/lib/onchain/deed';
import type { QuorumReason } from '@/lib/onchain/owner-freshness';

const NOW = Date.UTC(2026, 10, 6, 12, 0, 0);
const ALICE = 'bc1palice00000000000000000000000000000000000';
const BOB = 'bc1pbob0000000000000000000000000000000000000';
const CANON = 'aa11bb22cc33dd44ee55ff6677889900aa11bb22cc33dd44ee55ff6677889900i0';
const RECORD = { ownerAddress: ALICE, inscriptionId: CANON };

function canonicalDeed(verdict: CanonicalDeed['verdict'] = 'canonical'): CanonicalDeed {
  return {
    height: 720143,
    inscriptionId: verdict === 'canonical' ? CANON : null,
    ruleId: 'test-rule',
    verdict,
    resolvedAt: new Date(NOW).toISOString(),
    source: 'memory',
  };
}

function makeOwnership(
  opts: {
    address?: string | null;
    pending?: boolean;
    checkedAt?: string;
    chain?: 'ok' | 'unavailable' | 'unchecked';
    availCheckedAt?: string | null;
    lastVerifiedAt?: string | null;
    lastVerifiedOwner?: string | null;
    unavailableSince?: string | null;
    quorumReason?: QuorumReason | null;
    verdict?: CanonicalDeed['verdict'];
  } = {},
): BlockOwnership {
  return resolveDeedOwnership(
    RECORD,
    canonicalDeed(opts.verdict ?? 'canonical'),
    () => ({
      address: opts.address ?? null,
      pending: opts.pending ?? false,
      ...(opts.checkedAt ? { checkedAt: opts.checkedAt } : {}),
    }),
    () => ({
      chain: opts.chain ?? 'unchecked',
      checkedAt: opts.availCheckedAt ?? null,
      lastVerifiedAt: opts.lastVerifiedAt ?? null,
      lastVerifiedOwner: opts.lastVerifiedOwner ?? null,
      unavailableSince: opts.unavailableSince ?? null,
      ...(opts.quorumReason !== undefined ? { quorumReason: opts.quorumReason } : {}),
      // The server records the agreeing hosts beside every `chain: 'ok'` (getOwnerAvailability).
      ...(opts.chain === 'ok' ? { sources: ['esplora:mempool.space', 'esplora:blockstream.info'] } : {}),
    }),
  );
}

describe('deedChipView()', () => {
  it('turns green only when two-host agreement is under DEED_FRESH_MS (15 min) with no failure and matches the record', () => {
    const at3m = new Date(NOW - 3 * 60_000).toISOString();
    const o3m = makeOwnership({ address: ALICE, checkedAt: at3m, chain: 'ok', availCheckedAt: at3m, quorumReason: 'agreed' });
    expect(deedChipView(o3m, deedStatus(o3m, NOW), false, NOW)).toEqual({
      text: 'Deed verified on Bitcoin · 3 min ago',
      tone: 'ok',
      state: 'verified',
    });

    const at7m = new Date(NOW - 7 * 60_000).toISOString();
    const o7m = makeOwnership({ address: ALICE, checkedAt: at7m, chain: 'ok', availCheckedAt: at7m });
    expect(deedChipView(o7m, deedStatus(o7m, NOW), false, NOW)).toEqual({
      text: 'Deed verified on Bitcoin · 7 min ago',
      tone: 'ok',
      state: 'verified',
    });
  });

  it('drops to neutral "Last verified <age>" (no chain unreachable) when stale (>= DEED_FRESH_MS) with no failure, even if passed a verified status', () => {
    const staleAt = new Date(NOW - DEED_FRESH_MS).toISOString();
    const o = makeOwnership({ address: ALICE, checkedAt: staleAt, chain: 'ok', availCheckedAt: staleAt, lastVerifiedAt: staleAt });
    const syntheticVerified = { key: 'verified' as const, badge: 'Verified on Bitcoin', tone: 'verified' as const, detail: '' };
    const chip = deedChipView(o, syntheticVerified, false, NOW);
    expect(chip).toEqual({
      text: 'Last verified 15 min ago',
      tone: 'neutral',
      state: 'stale',
    });
    expect(deedChipView(o, deedStatus(o, NOW), false, NOW)).toEqual(chip);
  });

  it('turns amber when a check failed inside DEED_FRESH_MS, even if passed a verified status', () => {
    const last = new Date(NOW - 3 * 60_000).toISOString();
    const failedAt = new Date(NOW - 60_000).toISOString();
    const o = makeOwnership({
      address: ALICE,
      checkedAt: last,
      chain: 'unavailable',
      availCheckedAt: failedAt,
      unavailableSince: failedAt,
      lastVerifiedAt: last,
      quorumReason: 'no_source',
    });
    const syntheticVerified = { key: 'verified' as const, badge: 'Verified on Bitcoin', tone: 'verified' as const, detail: '' };
    expect(deedChipView(o, syntheticVerified, false, NOW)).toEqual({
      text: 'Last verified 3 min ago · chain unreachable',
      tone: 'warn',
      state: 'unreachable',
    });
  });

  it('maps one_source + lastVerifiedAt to amber "Last verified <age> · 1 of 2 sources"', () => {
    const last = new Date(NOW - 18 * 60_000).toISOString();
    const o = makeOwnership({ chain: 'unavailable', quorumReason: 'one_source', lastVerifiedAt: last, lastVerifiedOwner: ALICE });
    const chip = deedChipView(o, deedStatus(o, NOW), false, NOW);
    expect(chip).toEqual({
      text: 'Last verified 18 min ago · 1 of 2 sources',
      tone: 'warn',
      state: 'unreachable',
    });
  });

  it('maps no_source + lastVerifiedAt to amber "Last verified <age> · chain unreachable"', () => {
    const last = new Date(NOW - 2 * 3_600_000).toISOString();
    const o = makeOwnership({ chain: 'unavailable', quorumReason: 'no_source', lastVerifiedAt: last, lastVerifiedOwner: ALICE });
    const chip = deedChipView(o, deedStatus(o, NOW), false, NOW);
    expect(chip).toEqual({
      text: 'Last verified 2 h ago · chain unreachable',
      tone: 'warn',
      state: 'unreachable',
    });
  });

  it('maps one_source and no_source without lastVerifiedAt to amber "Unverified · Bitcoin unreachable"', () => {
    for (const quorumReason of ['one_source', 'no_source'] as const) {
      const o = makeOwnership({ chain: 'unavailable', quorumReason, lastVerifiedAt: null });
      const chip = deedChipView(o, deedStatus(o, NOW), false, NOW);
      expect(chip).toEqual({
        text: 'Unverified · Bitcoin unreachable',
        tone: 'warn',
        state: 'unreachable',
      });
    }
  });

  it('maps disputed holder quorum to amber "Sources disagree · rechecking"', () => {
    const last = new Date(NOW - 10 * 60_000).toISOString();
    const o = makeOwnership({ chain: 'unavailable', quorumReason: 'disputed', lastVerifiedAt: last });
    const chip = deedChipView(o, deedStatus(o, NOW), false, NOW);
    expect(chip).toEqual({
      text: 'Sources disagree · rechecking',
      tone: 'warn',
      state: 'holder-disputed',
    });
  });

  it('maps inscription-level disputed deed to amber "Deed disputed · under review"', () => {
    const o = makeOwnership({ verdict: 'disputed' });
    const chip = deedChipView(o, deedStatus(o, NOW), false, NOW);
    expect(chip).toEqual({
      text: 'Deed disputed · under review',
      tone: 'warn',
      state: 'disputed',
    });
  });

  it('maps DB != chain (registry-behind) to amber, never green', () => {
    const at = new Date(NOW - 60_000).toISOString();
    const o = makeOwnership({ address: BOB, checkedAt: at, chain: 'ok', availCheckedAt: at, quorumReason: 'agreed' });
    const chip = deedChipView(o, deedStatus(o, NOW), false, NOW);
    expect(chip.tone).toBe('warn');
    expect(chip.state).toBe('registry-behind');
    expect(chip.text).toContain('Holder on Bitcoin');
  });

  it('never leads any outage chip with "Deed not checked"', () => {
    const cases = [
      makeOwnership({ chain: 'unavailable', quorumReason: 'no_source', lastVerifiedAt: null }),
      makeOwnership({ chain: 'unavailable', quorumReason: 'no_source', lastVerifiedAt: new Date(NOW - 60_000).toISOString() }),
      makeOwnership({ chain: 'unavailable', quorumReason: 'one_source', lastVerifiedAt: new Date(NOW - 60_000).toISOString() }),
      makeOwnership({ chain: 'unavailable', quorumReason: 'disputed', lastVerifiedAt: new Date(NOW - 60_000).toISOString() }),
    ];
    for (const o of cases) {
      expect(deedChipView(o, deedStatus(o, NOW), false, NOW).text).not.toContain('Deed not checked');
    }
  });
});

describe('guardianChipView()', () => {
  it('prefixes normal guardian names with "Guardian "', () => {
    expect(
      guardianChipView({ name: 'Atlas', label: 'Takes messages', tone: 'neutral', key: 'takes-messages' }, false),
    ).toEqual({
      text: 'Guardian Atlas · Takes messages',
      tone: 'neutral',
      state: 'takes-messages',
    });
  });

  it.each([
    ['Guardian', 'Guardian · Takes messages'],
    ['guardian', 'guardian · Takes messages'],
    ['GUARDIAN', 'GUARDIAN · Takes messages'],
    ['Guardian 840000', 'Guardian 840000 · Takes messages'],
    ['guardian Ribbit', 'guardian Ribbit · Takes messages'],
    ['  Guardian Prime  ', 'Guardian Prime · Takes messages'],
  ])('does not duplicate "Guardian" when name is %p', (name, expected) => {
    const chip = guardianChipView({ name, label: 'Takes messages', tone: 'neutral', key: 'takes-messages' }, false);
    expect(chip?.text).toBe(expected);
    expect(chip?.text).not.toMatch(/guardian\s+guardian/i);
  });

  it('handles empty name, absent guardian, and degraded state cleanly', () => {
    expect(guardianChipView({ name: '   ', label: 'Takes messages', tone: 'neutral', key: 'takes-messages' }, false)?.text).toBe(
      'Guardian · Takes messages',
    );
    expect(guardianChipView(null, false)).toEqual({ text: 'No guardian yet', tone: 'neutral', state: 'none' });
    expect(guardianChipView({ name: 'Atlas', label: 'Takes messages', tone: 'neutral', key: 'takes-messages' }, true)).toBeNull();
  });
});
