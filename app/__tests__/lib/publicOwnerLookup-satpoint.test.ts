/**
 * The render cache keeps the output (satpoint) the two sources agreed on only
 * beside the holder it belongs to (proof page, /block/<height>/proof). A newer
 * check naming another holder, or no check at all, leaves it out.
 */

const mockGetInscriptionOwner = jest.fn();
const mockPeek = jest.fn();

jest.mock('@/lib/ownership-sync', () => ({
  getInscriptionOwner: (...a: unknown[]) => mockGetInscriptionOwner(...a),
}));
jest.mock('@/lib/onchain/owner-freshness', () => ({
  peekAgreedHolder: (...a: unknown[]) => mockPeek(...a),
}));
jest.mock('next/server', () => ({ after: jest.fn() }));

import { agreedSatpoint, lookupOwnerForRender, __resetPublicOwnerLookup } from '@/lib/publicOwnerLookup';

const INSCRIPTION = 'abc123i0';
const ALICE = 'bc1pseller0000000000000000000000000000000000';
const BOB = 'bc1pbuyer00000000000000000000000000000000000';
const SATPOINT = `${'ab'.repeat(32)}:1:0`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  jest.clearAllMocks();
  __resetPublicOwnerLookup();
});

describe('agreedSatpoint()', () => {
  it('gives the output when the latest agreement names the same holder', () => {
    mockPeek.mockReturnValue({ address: ALICE, satpoint: SATPOINT });
    expect(agreedSatpoint(INSCRIPTION, ALICE)).toBe(SATPOINT);
  });

  it('gives nothing when the latest agreement names another holder (mismatch)', () => {
    mockPeek.mockReturnValue({ address: BOB, satpoint: SATPOINT });
    expect(agreedSatpoint(INSCRIPTION, ALICE)).toBeNull();
  });

  it('gives nothing when there is no agreement or the read throws', () => {
    mockPeek.mockReturnValue(null);
    expect(agreedSatpoint(INSCRIPTION, ALICE)).toBeNull();
    mockPeek.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(agreedSatpoint(INSCRIPTION, ALICE)).toBeNull();
  });
});

describe('lookupOwnerForRender() carries the satpoint', () => {
  it('returns the satpoint beside the cached holder', async () => {
    mockGetInscriptionOwner.mockResolvedValue(ALICE);
    mockPeek.mockReturnValue({ address: ALICE, satpoint: SATPOINT });
    expect(lookupOwnerForRender(INSCRIPTION)).toEqual({ address: ALICE, pending: true });
    await settle();
    const hit = lookupOwnerForRender(INSCRIPTION);
    expect(hit.address).toBe(ALICE);
    expect(hit.satpoint).toBe(SATPOINT);
  });

  it('caches the holder without a satpoint on a mismatch', async () => {
    mockGetInscriptionOwner.mockResolvedValue(ALICE);
    mockPeek.mockReturnValue({ address: BOB, satpoint: SATPOINT });
    lookupOwnerForRender(INSCRIPTION);
    await settle();
    const hit = lookupOwnerForRender(INSCRIPTION);
    expect(hit.address).toBe(ALICE);
    expect(hit).not.toHaveProperty('satpoint');
  });

  it('never keeps a satpoint for a null holder', async () => {
    mockGetInscriptionOwner.mockResolvedValue(null);
    mockPeek.mockReturnValue({ address: ALICE, satpoint: SATPOINT });
    lookupOwnerForRender(INSCRIPTION);
    await settle();
    const hit = lookupOwnerForRender(INSCRIPTION);
    expect(hit.address).toBeNull();
    expect(hit).not.toHaveProperty('satpoint');
  });
});
