/**
 * Deed chip copy on the deed rule (bg95, PLAN-bg95 §7).
 *
 * The chip turns green only when the deed rule named the canonical deed, its
 * holder answered, and that holder equals the record. Every other state keeps
 * its own copy: checking (and only while a check runs), not checked because
 * Bitcoin could not be reached (with the time), not checked because no deed is
 * on file, disputed, and the registry behind the chain.
 */

import { DEED_FRESH_MS, deedStatus, formatChainTime, ageOf } from '@/app/(site)/block/[height]/deed-status';
import * as pageData from '@/lib/blockPageData';
import type { BlockOwnership } from '@/lib/blockPageData';
import type { CanonicalDeed } from '@/lib/onchain/deed';

const { resolveOwnership } = pageData;
// Absent on code before bg95; the cases that need it fail rather than crash the file.
const resolveDeedOwnership = (pageData as Record<string, unknown>).resolveDeedOwnership as
  | ((...a: unknown[]) => BlockOwnership)
  | undefined;

const ALICE = 'bc1palice';
const BOB = 'bc1pbob';
const STORED = 'cd031d5761e72f2ca1c7806fed7aae0f0ac94d7ced2c152692f9ff97aaf4afd4i0';
const CANON = 'aa11bb22cc33dd44ee55ff6677889900aa11bb22cc33dd44ee55ff6677889900i0';
const NOW = Date.UTC(2026, 10, 2, 12, 0, 0);
const record = { ownerAddress: ALICE, inscriptionId: STORED };

function deed(verdict: CanonicalDeed['verdict'], over: Partial<CanonicalDeed> = {}): CanonicalDeed {
  return {
    height: 612888,
    inscriptionId: verdict === 'canonical' ? CANON : null,
    ruleId: 'test-rule',
    verdict,
    resolvedAt: '2026-11-02T11:40:12.000Z',
    source: 'memory',
    ...over,
  };
}

const holder = (address: string | null, pending = false, checkedAt?: string) =>
  jest.fn(() => ({ address, pending, ...(checkedAt ? { checkedAt } : {}) }));
// The server records the agreeing hosts beside every `chain: 'ok'` (owner-freshness.ts getOwnerAvailability), so
// an `ok` fixture carries two of them unless a test sets its own.
const TWO_SOURCES = ['esplora:mempool.space', 'esplora:blockstream.info'];
const avail = (over: Record<string, unknown> = {}) =>
  jest.fn(() => ({
    chain: 'unchecked',
    checkedAt: null,
    lastVerifiedAt: null,
    unavailableSince: null,
    ...(over.chain === 'ok' && !('sources' in over) ? { sources: TWO_SOURCES } : {}),
    ...over,
  }));

function owned(d: CanonicalDeed, h = holder(null), a = avail(), rec: { ownerAddress: string | null; inscriptionId: string | null } = record) {
  if (!resolveDeedOwnership) throw new Error('resolveDeedOwnership is missing');
  return resolveDeedOwnership(rec, d, h, a);
}

describe('green only on the deed rule', () => {
  it('verified: canonical deed, fresh holder under DEED_FRESH_MS (15 min) with no failure → green with its age', () => {
    const at4m = new Date(NOW - 4 * 60_000).toISOString();
    const s4m = deedStatus(owned(deed('canonical'), holder(ALICE, false, at4m), avail({ chain: 'ok', checkedAt: at4m, quorumReason: 'agreed' })), NOW);
    expect(s4m.tone).toBe('verified');
    expect(s4m.badge).toBe('Verified on Bitcoin · 4 min ago');

    // Past DISPLAY_TTL_MS (5 min) but still under 15 min with no failure: stays green, not an outage.
    const at7m = new Date(NOW - 7 * 60_000).toISOString();
    const s7m = deedStatus(owned(deed('canonical'), holder(ALICE, false, at7m), avail({ chain: 'ok', checkedAt: at7m })), NOW);
    expect(s7m.tone).toBe('verified');
    expect(s7m.key).toBe('verified');
    expect(s7m.badge).toBe('Verified on Bitcoin · 7 min ago');
  });

  it('stale agreement at or beyond DEED_FRESH_MS (15 min) with no failure drops to neutral "Last verified <age>" (no chain unreachable)', () => {
    const atBoundary = new Date(NOW - DEED_FRESH_MS).toISOString();
    const sBoundary = deedStatus(owned(deed('canonical'), holder(ALICE, false, atBoundary), avail({ chain: 'ok', checkedAt: atBoundary, lastVerifiedAt: atBoundary })), NOW);
    expect(sBoundary.tone).toBe('neutral');
    expect(sBoundary.key).toBe('stale');
    expect(sBoundary.badge).toBe('Last verified 15 min ago');
    expect(sBoundary.badge).not.toContain('chain unreachable');

    const at20m = new Date(NOW - 20 * 60_000).toISOString();
    const s20m = deedStatus(owned(deed('canonical'), holder(ALICE, false, at20m), avail({ chain: 'ok', checkedAt: at20m })), NOW);
    expect(s20m.tone).toBe('neutral');
    expect(s20m.key).toBe('stale');
    expect(s20m.badge).toBe('Last verified 20 min ago');
    expect(s20m.badge).not.toContain('chain unreachable');
  });

  it('a check failure inside DEED_FRESH_MS (unavailableSince set or quorumReason non-agreed) is amber, never green', () => {
    const at3m = new Date(NOW - 3 * 60_000).toISOString();
    const failedSince = new Date(NOW - 60_000).toISOString();
    const s = deedStatus(
      owned(deed('canonical'), holder(ALICE, false, at3m), avail({ chain: 'unavailable', checkedAt: failedSince, unavailableSince: failedSince, lastVerifiedAt: at3m, quorumReason: 'no_source' })),
      NOW,
    );
    expect(s.tone).toBe('outage');
    expect(s.key).toBe('unreachable');
    expect(s.badge).toBe('Last verified 3 min ago · chain unreachable');
  });

  it('no green when the verdict is undetermined, even if the stored id’s holder equals the record', () => {
    // Before bg95 the page asked about the stored id and turned green here.
    const stored = resolveOwnership(record, ALICE);
    const undetermined: BlockOwnership = {
      ...stored,
      deed: { verdict: 'undetermined', canonicalId: null, checkedAt: null, unreachableSince: '2026-11-02T11:40:12.000Z' },
    };
    expect(deedStatus(undetermined, NOW).tone).not.toBe('verified');
    expect(deedStatus(stored, NOW).tone).not.toBe('verified');
  });

  it('the holder is looked up for the canonical id, never the stored one', () => {
    const h = holder(ALICE);
    owned(deed('canonical'), h);
    expect(h).toHaveBeenCalledWith(CANON);
    expect(h).not.toHaveBeenCalledWith(STORED);
  });

  it('no green for a verdict other than canonical, whatever else is set', () => {
    for (const v of ['undetermined', 'disputed', 'none'] as const) {
      expect(deedStatus(owned(deed(v), holder(ALICE)), NOW).tone).not.toBe('verified');
    }
  });
});

describe('every other state of PLAN §7', () => {
  it('checking: a holder lookup started this request', () => {
    const s = deedStatus(owned(deed('canonical'), holder(null, true)), NOW);
    expect(s.badge).toBe('Checking…');
    expect(s.tone).toBe('neutral');
    expect(s.detail).not.toMatch(/updates on its own/);
  });

  it('checking, queued: other checks fill the page’s slots, so this one has not started yet', () => {
    const queued = {
      ...resolveOwnership(record, null),
      checkPending: true,
      deed: { verdict: 'undetermined', canonicalId: null, checkedAt: null, unreachableSince: null, queued: true },
    } as BlockOwnership;
    const s = deedStatus(queued, NOW);
    expect(s.badge).toBe('Checking…');
    expect(s.tone).toBe('neutral');
    expect(s.detail).not.toContain('is running');
    expect(s.detail).not.toContain('Last recorded holder');
    expect(s.detail).toContain('Other blocks');
  });

  it('checking: the deed rule ran out of the render budget and keeps resolving', () => {
    const d = deed('undetermined', { reason: 'no deed answer within 300 ms; the check continues in the background', source: 'resolver' });
    expect(deedStatus(owned(d), NOW).badge).toBe('Checking…');
  });

  it('unreachable without lastVerifiedAt: "Unverified · Bitcoin unreachable"', () => {
    const s = deedStatus(owned(deed('undetermined', { reason: 'ord answered 403' })), NOW);
    expect(s.key).toBe('unreachable');
    expect(s.badge).toBe('Unverified · Bitcoin unreachable');
    expect(s.tone).toBe('outage');
    expect(s.detail).toContain('record unconfirmed');
    expect(s.detail).not.toContain('Last recorded holder');
  });

  it('no_source with lastVerifiedAt: amber "Last verified <age> · chain unreachable"', () => {
    const s = deedStatus(
      owned(
        deed('canonical'),
        holder(null),
        avail({
          chain: 'unavailable',
          quorumReason: 'no_source',
          unavailableSince: '2026-11-02T09:05:00.000Z',
          lastVerifiedAt: '2026-11-01T21:05:00.000Z',
        }),
      ),
      NOW,
    );
    expect(s.key).toBe('unreachable');
    expect(s.badge).toBe('Last verified 14 h ago · chain unreachable');
    expect(s.tone).toBe('outage');
    expect(s.detail).toContain('Last verified 2026-11-01 21:05 UTC');
    expect(s.detail).toContain('2026-11-02 09:05 UTC');
  });

  it('one_source with lastVerifiedAt: amber "Last verified <age> · 1 of 2 sources"', () => {
    const s = deedStatus(
      owned(
        deed('canonical'),
        holder(null),
        avail({
          chain: 'unavailable',
          quorumReason: 'one_source',
          unavailableSince: new Date(NOW - 5 * 60_000).toISOString(),
          lastVerifiedAt: new Date(NOW - 12 * 60_000).toISOString(),
        }),
      ),
      NOW,
    );
    expect(s.key).toBe('unreachable');
    expect(s.tone).toBe('outage');
    expect(s.badge).toBe('Last verified 12 min ago · 1 of 2 sources');
    expect(s.detail).toBe('Only 1 Bitcoin source answered; writes paused.');
  });

  it('one_source without lastVerifiedAt: amber "Unverified · Bitcoin unreachable"', () => {
    const s = deedStatus(
      owned(deed('canonical'), holder(null), avail({ chain: 'unavailable', quorumReason: 'one_source', lastVerifiedAt: null })),
      NOW,
    );
    expect(s.key).toBe('unreachable');
    expect(s.tone).toBe('outage');
    expect(s.badge).toBe('Unverified · Bitcoin unreachable');
  });

  it('holder quorum disputed: amber "Sources disagree · rechecking" even while pending', () => {
    const s = deedStatus(
      owned(
        deed('canonical'),
        holder(null, true),
        avail({
          chain: 'unavailable',
          quorumReason: 'disputed',
          lastVerifiedAt: new Date(NOW - 10 * 60_000).toISOString(),
        }),
      ),
      NOW,
    );
    expect(s.key).toBe('holder-disputed');
    expect(s.tone).toBe('outage');
    expect(s.badge).toBe('Sources disagree · rechecking');
    expect(s.detail).toContain('Bitcoin sources do not agree on the holder');
  });

  it('not checked: no deed on file', () => {
    const s = deedStatus(owned(deed('undetermined', { reason: 'ord answered 403' }), holder(null), avail(), { ownerAddress: ALICE, inscriptionId: null }), NOW);
    expect(s.badge).toBe('Not checked · no deed on file');
    expect(s.tone).toBe('neutral');
  });

  it('disputed', () => {
    const s = deedStatus(owned(deed('disputed')), NOW);
    expect(s.badge).toBe('Deed disputed · under review');
    expect(s.tone).toBe('outage');
    expect(s.detail).toContain('Bitcoin sources do not agree');
  });

  it('registry behind: canonical holder answered and differs from the record', () => {
    // The render cache always dates a holder it serves; a holder with no time is not fresh (review 3c).
    const at1m = new Date(NOW - 60_000).toISOString();
    const s = deedStatus(owned(deed('canonical'), holder(BOB, false, at1m), avail({ chain: 'ok', checkedAt: at1m })), NOW);
    expect(s.badge).toBe('Holder on Bitcoin · record catching up');
    expect(s.tone).toBe('neutral');
  });

  it('no copy says "live"', () => {
    const all = [
      owned(deed('canonical'), holder(ALICE)),
      owned(deed('canonical'), holder(ALICE, false, new Date(NOW - 20 * 60_000).toISOString()), avail({ chain: 'ok' })),
      owned(deed('canonical'), holder(BOB)),
      owned(deed('canonical'), holder(null, true)),
      owned(deed('canonical'), holder(null), avail({ chain: 'unavailable', quorumReason: 'one_source', lastVerifiedAt: new Date(NOW - 60_000).toISOString() })),
      owned(deed('canonical'), holder(null), avail({ chain: 'unavailable', quorumReason: 'no_source', lastVerifiedAt: new Date(NOW - 60_000).toISOString() })),
      owned(deed('canonical'), holder(null), avail({ chain: 'unavailable', quorumReason: 'disputed' })),
      owned(deed('undetermined')),
      owned(deed('disputed')),
      owned(deed('none')),
      owned(deed('undetermined'), holder(null), avail(), { ownerAddress: ALICE, inscriptionId: null }),
    ].map((o) => deedStatus(o, NOW));
    for (const s of all) expect(`${s.badge} ${s.detail}`).not.toMatch(/\blive\b/i);
  });
});

describe('the chip dates the holder it shows', () => {
  const ago = (sec: number) => new Date(NOW - sec * 1000).toISOString();

  it('a failed live check after a cached success never yields green "just now"', () => {
    // The holder was cached 3 min ago; a live check 15 s ago failed.
    const s = deedStatus(
      owned(
        deed('canonical'),
        holder(ALICE, false, ago(180)),
        avail({ chain: 'unavailable', checkedAt: ago(15), unavailableSince: ago(15), lastVerifiedAt: ago(180) }),
      ),
      NOW,
    );
    expect(s.tone).not.toBe('verified');
    expect(s.badge).not.toContain('just now');
    expect(s.tone).toBe('outage');
    expect(s.badge).toBe('Last verified 3 min ago · chain unreachable');
  });

  it('a cached holder 4 minutes old reads "4 min ago", not "just now"', () => {
    // A newer check of any caller (10 s ago) must not lend the chip its age.
    const s = deedStatus(
      owned(deed('canonical'), holder(ALICE, false, ago(240)), avail({ chain: 'ok', checkedAt: ago(10), lastVerifiedAt: ago(10) })),
      NOW,
    );
    expect(s.tone).toBe('verified');
    expect(s.badge).toBe('Verified on Bitcoin · 4 min ago');
  });

  // Review 2026-12-14 finding 3b: a holder carried past a failed check has no agreeing sources of its own,
  // so it is no longer green; it reads as the last verified holder (neutral), dated by the holder.
  it('a failure older than the cached holder leaves the chip neutral, dated by the holder', () => {
    const s = deedStatus(
      owned(
        deed('canonical'),
        holder(ALICE, false, ago(60)),
        avail({ chain: 'unavailable', checkedAt: ago(90), unavailableSince: ago(90), lastVerifiedAt: ago(60) }),
      ),
      NOW,
    );
    expect(s.tone).toBe('neutral');
    expect(s.badge).toBe('Last verified 1 min ago');
  });

  it('a cached holder with no time on it is never green while the latest check failed', () => {
    const s = deedStatus(
      owned(deed('canonical'), holder(ALICE), avail({ chain: 'unavailable', checkedAt: ago(5), unavailableSince: ago(5) })),
      NOW,
    );
    expect(s.tone).toBe('outage');
  });
});

it('formats chain times in one fixed zone', () => {
  expect(formatChainTime('2026-10-22T23:36:49.123Z')).toBe('2026-10-22 23:36 UTC');
});

it('ages', () => {
  expect(ageOf(new Date(NOW - 20_000).toISOString(), NOW)).toBe('just now');
  expect(ageOf(new Date(NOW - 7 * 60_000).toISOString(), NOW)).toBe('7 min ago');
  expect(ageOf(new Date(NOW - 5 * 3_600_000).toISOString(), NOW)).toBe('5 h ago');
});
