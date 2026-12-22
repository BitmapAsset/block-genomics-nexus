/**
 * @jest-environment jsdom
 */

/**
 * Server HTML contract for DeedCard:
 *   - stale DB owner during an outage is NEVER shown as holder or under "Held by"
 *   - DB owner shown during an outage ONLY as "Last recorded" when it equals lastVerifiedOwner
 *   - DB != chain shows ONLY the live chain owner, hiding the stale DB owner
 *   - fresh green under DEED_FRESH_MS (15 min) with no failure; stale without failure is neutral; failed/disputed is amber
 */

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {} }));

import { renderToStaticMarkup } from 'react-dom/server';
import DeedCard from '@/app/(site)/block/[height]/deed-card';
import { DEED_FRESH_MS, deedStatus } from '@/app/(site)/block/[height]/deed-status';
import { resolveDeedOwnership, shortenAddress, type BlockOwnership, type BlockPageData } from '@/lib/blockPageData';
import type { CanonicalDeed } from '@/lib/onchain/deed';

const NOW = Date.UTC(2026, 10, 6, 12, 0, 0);
const HEIGHT = 840000;
const OLD_OWNER = 'bc1pold0wner000000000000000000000000000000000000000000000000001';
const BUYER = 'bc1pnewbuyer00000000000000000000000000000000000000000000000000002';
const CANON = 'aa11bb22cc33dd44ee55ff6677889900aa11bb22cc33dd44ee55ff6677889900i0';
// The server records the agreeing hosts beside every `chain: 'ok'` (owner-freshness.ts getOwnerAvailability).
const TWO_SOURCES = ['esplora:mempool.space', 'esplora:blockstream.info'];

const canonicalDeed: CanonicalDeed = {
  height: HEIGHT,
  inscriptionId: CANON,
  ruleId: 'test-rule',
  verdict: 'canonical',
  resolvedAt: new Date(NOW).toISOString(),
  source: 'memory',
};

function pageData(ownership: BlockOwnership, over: Partial<BlockPageData> = {}): BlockPageData {
  return {
    height: HEIGHT,
    claimed: true,
    label: null,
    ownership,
    objects: [],
    objectCount: 0,
    parcels: [],
    parcelCount: 0,
    experiences: [],
    experienceCount: 0,
    chain: null,
    market: null,
    degraded: false,
    ...over,
  };
}

function renderCard(ownership: BlockOwnership, holder = false): string {
  const status = ownership.onChainOwner || ownership.registeredOwner ? deedStatus(ownership, NOW) : null;
  return renderToStaticMarkup(<DeedCard data={pageData(ownership)} status={status} holder={holder} now={NOW} />);
}

describe('DeedCard honest holder contract', () => {
  it('never shows a stale database owner during an outage when never 2-host verified (840000 case)', () => {
    const o = resolveDeedOwnership(
      { ownerAddress: OLD_OWNER, inscriptionId: CANON },
      canonicalDeed,
      () => ({ address: null, pending: false }),
      () => ({
        chain: 'unavailable',
        checkedAt: new Date(NOW).toISOString(),
        lastVerifiedAt: null,
        lastVerifiedOwner: null,
        unavailableSince: new Date(NOW).toISOString(),
        quorumReason: 'no_source',
      }),
    );
    const html = renderCard(o);
    expect(html).toContain('Holder unavailable · Bitcoin unreachable');
    expect(html).not.toContain(OLD_OWNER);
    expect(html).not.toContain(shortenAddress(OLD_OWNER));
    expect(html).not.toContain('Held by');
    expect(html).not.toContain('This is the last holder we confirmed');
    expect(html).not.toContain('Not yet on Block Genomics');
    expect(html).toContain('data-tone="warn"');
  });

  it('during an outage shows registeredOwner only as "Last recorded" (never "Held by") when it equals lastVerifiedOwner', () => {
    const last = new Date(NOW - 20 * 60_000).toISOString();
    const o = resolveDeedOwnership(
      { ownerAddress: OLD_OWNER, inscriptionId: CANON },
      canonicalDeed,
      () => ({ address: null, pending: false }),
      () => ({
        chain: 'unavailable',
        checkedAt: new Date(NOW).toISOString(),
        lastVerifiedAt: last,
        lastVerifiedOwner: OLD_OWNER,
        unavailableSince: new Date(NOW - 5 * 60_000).toISOString(),
        quorumReason: 'one_source',
      }),
    );
    const html = renderCard(o);
    expect(html).toContain('Last verified holder');
    expect(html).toContain('Last recorded');
    expect(html).toContain(shortenAddress(OLD_OWNER));
    expect(html).not.toContain('Held by');
    expect(html).toContain('Last verified 20 min ago · 1 of 2 sources');
  });

  it('when DB differs from chain, shows only the live on-chain owner and hides the stale DB owner', () => {
    const at = new Date(NOW - 60_000).toISOString();
    const o = resolveDeedOwnership(
      { ownerAddress: OLD_OWNER, inscriptionId: CANON },
      canonicalDeed,
      () => ({ address: BUYER, pending: false, checkedAt: at }),
      () => ({
        chain: 'ok',
        checkedAt: at,
        lastVerifiedAt: at,
        lastVerifiedOwner: BUYER,
        unavailableSince: null,
        quorumReason: 'agreed',
        sources: TWO_SOURCES,
      }),
    );
    const html = renderCard(o);
    expect(html).toContain('Holder on Bitcoin');
    expect(html).toContain(shortenAddress(BUYER));
    expect(html).not.toContain(OLD_OWNER);
    expect(html).not.toContain(shortenAddress(OLD_OWNER));
    expect(html).toContain('data-tone="warn"');
  });

  it('shows green Verified when under DEED_FRESH_MS (15 min) with no failure, and drops to neutral when stale', () => {
    const freshAt = new Date(NOW - 7 * 60_000).toISOString();
    const fresh = resolveDeedOwnership(
      { ownerAddress: OLD_OWNER, inscriptionId: CANON },
      canonicalDeed,
      () => ({ address: OLD_OWNER, pending: false, checkedAt: freshAt }),
      () => ({ chain: 'ok', checkedAt: freshAt, lastVerifiedAt: freshAt, lastVerifiedOwner: OLD_OWNER, unavailableSince: null, quorumReason: 'agreed', sources: TWO_SOURCES }),
    );
    const freshHtml = renderCard(fresh);
    expect(freshHtml).toContain('data-tone="ok"');
    expect(freshHtml).toContain('Held by');
    expect(freshHtml).toContain(shortenAddress(OLD_OWNER));

    const staleAt = new Date(NOW - DEED_FRESH_MS - 60_000).toISOString();
    const stale = resolveDeedOwnership(
      { ownerAddress: OLD_OWNER, inscriptionId: CANON },
      canonicalDeed,
      () => ({ address: OLD_OWNER, pending: false, checkedAt: staleAt }),
      () => ({ chain: 'ok', checkedAt: staleAt, lastVerifiedAt: staleAt, lastVerifiedOwner: OLD_OWNER, unavailableSince: null, quorumReason: 'agreed', sources: TWO_SOURCES }),
    );
    const staleHtml = renderCard(stale);
    expect(staleHtml).not.toContain('data-tone="ok"');
    expect(staleHtml).not.toContain('data-tone="warn"');
    expect(staleHtml).not.toContain('chain unreachable');
    expect(staleHtml).not.toContain('Held by');
    expect(staleHtml).toContain('data-tone="neutral"');
    expect(staleHtml).toContain('Last verified 16 min ago');
    expect(staleHtml).toContain('Last recorded');
  });

  it('renders amber Sources disagree state when holder quorum is disputed', () => {
    const o = resolveDeedOwnership(
      { ownerAddress: OLD_OWNER, inscriptionId: CANON },
      canonicalDeed,
      () => ({ address: null, pending: false }),
      () => ({
        chain: 'unavailable',
        checkedAt: new Date(NOW).toISOString(),
        lastVerifiedAt: null,
        lastVerifiedOwner: null,
        unavailableSince: new Date(NOW).toISOString(),
        quorumReason: 'disputed',
      }),
    );
    const html = renderCard(o);
    expect(html).toContain('Sources disagree');
    expect(html).toContain('Bitcoin sources do not agree');
    expect(html).toContain('Holder unavailable · sources disagree');
    expect(html).not.toContain(shortenAddress(OLD_OWNER));
    expect(html).not.toContain('Held by');
  });
});
