/**
 * Unit tests for `src/lib/doors/policy.ts`:
 * Covers every branch of the pure access-policy function with injected
 * ownership answers and pass-signature verification results.
 */

import {
  checkPassStatic,
  evaluateDoorPolicy,
  isVisitorOnAllowList,
  type DoorPolicyDoor,
} from '@/lib/doors/policy';
import type { SignedDoorPass } from '@/lib/doors/types';

const FAKE_OWNER = 'bc1qfakeowner000000000000000000000000000001';
const FAKE_BUYER = 'bc1qfakebuyer000000000000000000000000000002';
const FAKE_GUEST = 'bc1qfakeguest000000000000000000000000000003';
const FAKE_PASS_GUEST = 'bc1qfakepassguest00000000000000000000000004';
const FAKE_STRANGER = 'bc1qfakestranger000000000000000000000000005';

const NOW_MS = Date.parse('2026-12-09T12:00:00.000Z');
const FUTURE_ISO = '2026-12-10T12:00:00.000Z';
const PAST_ISO = '2026-12-09T11:59:59.000Z';

const BASE_DOOR: DoorPolicyDoor = {
  id: 'door_fake_001',
  blockHeight: 840000,
  parcelTxIndex: 5,
  policyOwnerAddress: FAKE_OWNER,
  allowList: [FAKE_GUEST],
  revokedPassIds: ['pass_revoked_001'],
  enabled: true,
};

function makePass(overrides: Partial<SignedDoorPass> = {}): SignedDoorPass {
  return {
    v: 1,
    blockHeight: BASE_DOOR.blockHeight,
    parcelTxIndex: BASE_DOOR.parcelTxIndex,
    doorId: BASE_DOOR.id,
    visitorAddress: FAKE_PASS_GUEST,
    ownerAddress: FAKE_OWNER,
    passId: 'pass_valid_001',
    expiresAt: FUTURE_ISO,
    ownerSignature: 'FAKE_OWNER_PASS_SIG_001',
    ...overrides,
  };
}

describe('doors/policy — evaluateDoorPolicy', () => {
  it('denies everyone when the door is disabled', () => {
    const res = evaluateDoorPolicy({
      door: { ...BASE_DOOR, enabled: false },
      visitorAddress: FAKE_OWNER,
      nowMs: NOW_MS,
      visitorOwnership: 'owner',
    });
    expect(res.status).toBe('deny');
    if (res.status === 'deny') {
      expect(res.decision).toBe('deny');
      expect(res.authMethod).toBe('denied');
      expect(res.reason).toMatch(/disabled/i);
    }
  });

  it('allows the live block owner immediately, even if unlisted and policyOwnerAddress differs', () => {
    const res = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_BUYER,
      nowMs: NOW_MS,
      visitorOwnership: 'owner',
    });
    expect(res).toEqual({
      status: 'allow',
      decision: 'allow',
      authMethod: 'owner',
      passId: null,
      passOwnerAddress: null,
      passSignature: null,
    });
  });

  it('returns unavailable when visitor ownership check cannot reach indexers', () => {
    const res = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_GUEST,
      nowMs: NOW_MS,
      visitorOwnership: 'unavailable',
      policyOwnerOwnership: 'owner',
    });
    expect(res.status).toBe('unavailable');
  });

  it('allows an allow-listed visitor (with bech32 case normalization) when policyOwnerAddress owns the block live', () => {
    expect(isVisitorOnAllowList(BASE_DOOR.allowList, FAKE_GUEST.toUpperCase())).toBe(true);

    const res = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_GUEST.toUpperCase(),
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      policyOwnerOwnership: 'owner',
    });
    expect(res).toEqual({
      status: 'allow',
      decision: 'allow',
      authMethod: 'allowlist',
      passId: null,
      passOwnerAddress: null,
      passSignature: null,
    });
  });

  it('denies an allow-listed visitor when the block was sold (policyOwnerAddress no longer owns live)', () => {
    const res = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_GUEST,
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      policyOwnerOwnership: 'not_owner',
    });
    expect(res.status).toBe('deny');
    if (res.status === 'deny') {
      expect(res.authMethod).toBe('denied');
      expect(res.reason).toMatch(/owner changed/i);
    }
  });

  it('returns unavailable when allow-listed visitor check hits indexer outage on policyOwnerAddress', () => {
    const res = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_GUEST,
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      policyOwnerOwnership: 'unavailable',
    });
    expect(res.status).toBe('unavailable');
  });

  it('allows a valid owner-signed pass when signature verifies, pass is active, and pass issuer owns live', () => {
    const pass = makePass();
    const res = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_PASS_GUEST,
      pass,
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      passSignatureValid: true,
      passOwnerOwnership: 'owner',
    });
    expect(res).toEqual({
      status: 'allow',
      decision: 'allow',
      authMethod: 'owner_pass',
      passId: 'pass_valid_001',
      passOwnerAddress: FAKE_OWNER,
      passSignature: 'FAKE_OWNER_PASS_SIG_001',
    });
  });

  it('falls through from a stale allowlist to a valid pass signed by the new owner', () => {
    const passFromBuyer = makePass({
      visitorAddress: FAKE_GUEST,
      ownerAddress: FAKE_BUYER,
      passId: 'pass_new_owner_001',
    });
    const res = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_GUEST,
      pass: passFromBuyer,
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      policyOwnerOwnership: 'not_owner',
      passSignatureValid: true,
      passOwnerOwnership: 'owner',
    });
    expect(res.status).toBe('allow');
    if (res.status === 'allow') {
      expect(res.authMethod).toBe('owner_pass');
      expect(res.passOwnerAddress).toBe(FAKE_BUYER);
    }
  });

  it('denies an expired or revoked pass', () => {
    const expired = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_PASS_GUEST,
      pass: makePass({ expiresAt: PAST_ISO }),
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      passSignatureValid: true,
      passOwnerOwnership: 'owner',
    });
    expect(expired.status).toBe('deny');
    if (expired.status === 'deny') expect(expired.reason).toMatch(/expired/i);

    const exactBoundary = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_PASS_GUEST,
      pass: makePass({ expiresAt: new Date(NOW_MS).toISOString() }),
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      passSignatureValid: true,
      passOwnerOwnership: 'owner',
    });
    expect(exactBoundary.status).toBe('deny');

    const revoked = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_PASS_GUEST,
      pass: makePass({ passId: 'pass_revoked_001' }),
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      passSignatureValid: true,
      passOwnerOwnership: 'owner',
    });
    expect(revoked.status).toBe('deny');
    if (revoked.status === 'deny') expect(revoked.reason).toMatch(/revoked/i);
  });

  it('denies passes with mismatched door, block, parcel, visitor, invalid sig, or former owner', () => {
    expect(checkPassStatic(makePass({ doorId: 'door_other' }), BASE_DOOR, FAKE_PASS_GUEST, NOW_MS).ok).toBe(false);
    expect(checkPassStatic(makePass({ blockHeight: 840001 }), BASE_DOOR, FAKE_PASS_GUEST, NOW_MS).ok).toBe(false);
    expect(checkPassStatic(makePass({ parcelTxIndex: 99 }), BASE_DOOR, FAKE_PASS_GUEST, NOW_MS).ok).toBe(false);
    expect(checkPassStatic(makePass({ visitorAddress: FAKE_STRANGER }), BASE_DOOR, FAKE_PASS_GUEST, NOW_MS).ok).toBe(false);

    const badSig = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_PASS_GUEST,
      pass: makePass(),
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      passSignatureValid: false,
      passOwnerOwnership: 'owner',
    });
    expect(badSig.status).toBe('deny');

    const soldBlock = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_PASS_GUEST,
      pass: makePass(),
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      passSignatureValid: true,
      passOwnerOwnership: 'not_owner',
    });
    expect(soldBlock.status).toBe('deny');

    const outage = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_PASS_GUEST,
      pass: makePass(),
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
      passSignatureValid: true,
      passOwnerOwnership: 'unavailable',
    });
    expect(outage.status).toBe('unavailable');
  });

  it('denies an unlisted stranger with no pass', () => {
    const res = evaluateDoorPolicy({
      door: BASE_DOOR,
      visitorAddress: FAKE_STRANGER,
      nowMs: NOW_MS,
      visitorOwnership: 'not_owner',
    });
    expect(res).toEqual({
      status: 'deny',
      decision: 'deny',
      authMethod: 'denied',
      reason: 'Visitor is not authorized for this door',
      passId: null,
      passOwnerAddress: null,
      passSignature: null,
    });
  });
});
