/**
 * The holder rule and the "Your deed" holder status line (bg98a2 + honest deed), both pure.
 *
 * (a) `isHolderWallet` requires a live `onChainOwner` equal to the connected
 * wallet (never falls back to `registeredOwner`); (b) every row of the holder
 * line, on ownerships built by `resolveDeedOwnership`; (c) "You hold this deed"
 * only on the deed rule; (d) an unclaimed block has no holder.
 */

import { displayOwner, resolveDeedOwnership, verifiedOnDeedRule, type BlockOwnership } from '@/lib/blockPageData';
import { ageOf, deedStatus } from '@/app/(site)/block/[height]/deed-status';
import { holderDeedLine, isHolderWallet } from '@/app/(site)/block/[height]/holder-view';

const NOW = Date.UTC(2026, 10, 2, 12, 0, 0);
const HEIGHT = 612888;
const A = 'bc1pholderviewexampleaaaaaaaaaaaaaaaaaaaaaaaaaaa1';
const B = 'bc1pholderviewexamplebbbbbbbbbbbbbbbbbbbbbbbbbbb2';
const STORED = 'storedinscriptionforholderview0i0';
const RECORD_LINE = 'On record for your wallet · not checked';

/** Live on-chain holder rule: requires connected non-empty wallet equal to live `onChainOwner`. */
function liveHolderRule(w: { isConnected: boolean; walletAddress: string | null }, o: { onChainOwner: string | null; registeredOwner: string | null }) {
  if (!w.isConnected || !w.walletAddress) return false;
  return o.onChainOwner !== null && o.onChainOwner === w.walletAddress;
}

describe('isHolderWallet: requires a live on-chain owner, row by row', () => {
  const wallets: (string | null)[] = [null, '', A, B];
  const owners: (string | null)[] = [null, A, B];
  const rows: [boolean, string | null, string | null, string | null][] = [];
  for (const isConnected of [true, false])
    for (const walletAddress of wallets)
      for (const onChainOwner of owners) for (const registeredOwner of owners) rows.push([isConnected, walletAddress, onChainOwner, registeredOwner]);

  it('covers the empty-address rows', () => {
    expect(rows.filter((r) => r[1] === '').length).toBe(18);
    expect(rows).toHaveLength(72);
  });

  it.each(rows)('connected %s · wallet %p · on chain %p · record %p', (isConnected, walletAddress, onChainOwner, registeredOwner) => {
    const w = { isConnected, walletAddress };
    const o = { onChainOwner, registeredOwner };
    expect(isHolderWallet(w, o)).toBe(liveHolderRule(w, o));
  });

  it('stale DB owner during an outage never unlocks "Your deed"', () => {
    expect(isHolderWallet({ isConnected: true, walletAddress: A }, { onChainOwner: null, registeredOwner: A })).toBe(false);
  });

  it('when DB differs from chain, only the live on-chain owner qualifies', () => {
    expect(isHolderWallet({ isConnected: true, walletAddress: A }, { onChainOwner: B, registeredOwner: A })).toBe(false);
    expect(isHolderWallet({ isConnected: true, walletAddress: B }, { onChainOwner: B, registeredOwner: A })).toBe(true);
  });

  it('an empty address is never a holder, even against an empty record', () => {
    expect(isHolderWallet({ isConnected: true, walletAddress: '' }, { onChainOwner: null, registeredOwner: '' })).toBe(false);
  });

  it('compares exact strings, no case folding', () => {
    expect(isHolderWallet({ isConnected: true, walletAddress: A.toUpperCase() }, { onChainOwner: A, registeredOwner: A })).toBe(false);
  });
});

describe('an unclaimed block has no holder', () => {
  it.each([null, '', A])('wallet %p', (walletAddress) => {
    const o = { onChainOwner: null, registeredOwner: null };
    expect(displayOwner({ ...o, inscriptionId: null, inSync: false, indeterminate: true, checkPending: false })).toBeNull();
    expect(isHolderWallet({ isConnected: true, walletAddress }, o)).toBe(false);
  });
});

// ── Ownerships for every deed key, through the deed rule ──

const deedAt = (verdict: 'canonical' | 'disputed' | 'none' | 'undetermined', reason?: string) => ({
  height: HEIGHT,
  inscriptionId: verdict === 'canonical' ? STORED : null,
  ruleId: 'test-rule',
  verdict,
  resolvedAt: new Date(NOW).toISOString(),
  ...(reason ? { reason } : {}),
  source: 'resolver',
});
// The server records the agreeing hosts beside every `chain: 'ok'` (owner-freshness.ts getOwnerAvailability).
const okChain = () => ({
  chain: 'ok' as const,
  checkedAt: null,
  lastVerifiedAt: null,
  unavailableSince: null,
  sources: ['esplora:mempool.space', 'esplora:blockstream.info'],
});
const unchecked = () => ({ chain: 'unchecked' as const, checkedAt: null, lastVerifiedAt: null, unavailableSince: null });

function own(
  record: { ownerAddress: string | null; inscriptionId: string | null },
  verdict: 'canonical' | 'disputed' | 'none' | 'undetermined',
  holder: { address: string | null; pending: boolean; checkedAt?: string } = { address: null, pending: false },
  reason?: string,
): BlockOwnership {
  return resolveDeedOwnership(record, deedAt(verdict, reason) as Parameters<typeof resolveDeedOwnership>[1], () => holder, holder.address ? okChain : unchecked);
}

const FOUR_MIN = new Date(NOW - 4 * 60_000).toISOString();

const CASES: { name: string; o: BlockOwnership; key: string; line: string | null }[] = [
  { name: 'verified with its age', o: own({ ownerAddress: A, inscriptionId: STORED }, 'canonical', { address: A, pending: false, checkedAt: FOUR_MIN }), key: 'verified', line: 'You hold this deed · checked 4 min ago' },
  { name: 'registry behind', o: own({ ownerAddress: B, inscriptionId: STORED }, 'canonical', { address: A, pending: false, checkedAt: FOUR_MIN }), key: 'registry-behind', line: null },
  { name: 'disputed', o: own({ ownerAddress: A, inscriptionId: STORED }, 'disputed'), key: 'disputed', line: null },
  { name: 'no deed found', o: own({ ownerAddress: A, inscriptionId: STORED }, 'none'), key: 'no-deed-found', line: null },
  { name: 'unreachable', o: own({ ownerAddress: A, inscriptionId: STORED }, 'undetermined', undefined, 'ord answered 403'), key: 'unreachable', line: RECORD_LINE },
  { name: 'checking', o: own({ ownerAddress: A, inscriptionId: STORED }, 'undetermined', undefined, 'no deed answer within 800 ms'), key: 'checking', line: RECORD_LINE },
  { name: 'no deed on file', o: own({ ownerAddress: A, inscriptionId: null }, 'undetermined', undefined, 'ord answered 403'), key: 'no-deed-on-file', line: RECORD_LINE },
];

describe('holderDeedLine: one line per deed key', () => {
  it.each(CASES.map((c) => [c.name, c]))('%s', (_n, c) => {
    const status = deedStatus(c.o, NOW);
    expect(status.key).toBe(c.key);
    expect(holderDeedLine(c.o, status, NOW)).toBe(c.line);
  });

  it('covers every deed key', () => {
    expect(new Set(CASES.map((c) => c.key)).size).toBe(7);
  });

  it('"You hold this deed" only when the deed rule holds', () => {
    for (const c of CASES) {
      const line = holderDeedLine(c.o, deedStatus(c.o, NOW), NOW) ?? '';
      expect(line.startsWith('You hold this deed')).toBe(verifiedOnDeedRule(c.o));
    }
  });

  // Review 2026-12-14 finding 3c: a holder with no check time is not fresh, so not verified (was: verified, "You hold this deed").
  it('a holder without a check time is stale, not verified, and keeps the visitor text', () => {
    const o = own({ ownerAddress: A, inscriptionId: STORED }, 'canonical', { address: A, pending: false });
    const status = deedStatus(o, NOW);
    expect(status).toMatchObject({ key: 'stale', tone: 'neutral' });
    expect(holderDeedLine(o, status, NOW)).toBeNull();
  });

  it('a "verified" key without the deed rule keeps the visitor text', () => {
    const o = own({ ownerAddress: A, inscriptionId: STORED }, 'disputed');
    expect(holderDeedLine(o, { key: 'verified', badge: 'x', tone: 'verified', detail: 'x' }, NOW)).toBeNull();
  });

  it('holder-disputed keeps the visitor text', () => {
    const o = resolveDeedOwnership(
      { ownerAddress: A, inscriptionId: STORED },
      deedAt('canonical') as Parameters<typeof resolveDeedOwnership>[1],
      () => ({ address: null, pending: false }),
      () => ({ chain: 'unavailable', checkedAt: new Date(NOW).toISOString(), lastVerifiedAt: null, unavailableSince: null, quorumReason: 'disputed' }),
    );
    const status = deedStatus(o, NOW);
    expect(status.key).toBe('holder-disputed');
    expect(holderDeedLine(o, status, NOW)).toBeNull();
  });

  // holder-view.ts says ageOf's age forms again (browser bundle); each age reads as deed-status's ageOf says it.
  // Ages past DEED_FRESH_MS (15 min) are no longer marked `verified` by `deedStatus`, so pass a verified status directly
  // here to pin ageOf parity across the full range, and separately assert stale checks leave `verified`.
  const SEC = 1_000;
  const MIN = 60 * SEC;
  const HOUR = 60 * MIN;
  const AGES: [string, number][] = [
    ['0 s', 0],
    ['59 s', 59 * SEC],
    ['1 min', MIN],
    ['59 min', 59 * MIN],
    ['59 min 59 s', 59 * MIN + 59 * SEC],
    ['1 h', HOUR],
    ['47 h', 47 * HOUR],
    ['47 h 59 min', 47 * HOUR + 59 * MIN],
    ['48 h', 48 * HOUR],
    ['100 days', 100 * 24 * HOUR],
    ['5 min in the future', -5 * MIN],
  ];

  const VERIFIED_STATUS = { key: 'verified' as const, badge: 'Verified on Bitcoin', tone: 'verified' as const, detail: '' };

  it.each(AGES)('the age %s reads as deed-status says it', (_n, age) => {
    const checkedAt = new Date(NOW - age).toISOString();
    const o = own({ ownerAddress: A, inscriptionId: STORED }, 'canonical', { address: A, pending: false, checkedAt });
    expect(holderDeedLine(o, VERIFIED_STATUS, NOW)).toBe(`You hold this deed · checked ${ageOf(checkedAt, NOW)}`);
  });

  it('a long age is said in full (no cap), while deedStatus treats it as stale', () => {
    const checkedAt = new Date(NOW - 123 * 86_400_000).toISOString();
    const o = own({ ownerAddress: A, inscriptionId: STORED }, 'canonical', { address: A, pending: false, checkedAt });
    expect(holderDeedLine(o, VERIFIED_STATUS, NOW)).toBe('You hold this deed · checked 123 days ago');
    const status = deedStatus(o, NOW);
    expect(status).toMatchObject({ key: 'stale', tone: 'neutral', badge: 'Last verified 123 days ago' });
    expect(holderDeedLine(o, status, NOW)).toBeNull();
  });
});
