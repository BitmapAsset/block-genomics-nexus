/**
 * Unit tests for `src/lib/doors/crypto.ts`:
 * - Canonical knock and pass messages (fixed field order, LF-only, strict parse)
 * - Bitcoin address normalization (bech32 lowercased, Base58 case-preserved)
 * - Deterministic SHA-256 `entryHash` over closed row fields + `prevHash`
 * - Hash-chain verification failing on any altered, re-hashed, or dropped row
 * - Optional Ed25519 server attestation sign/verify helper
 */

import {
  addressesEqual,
  buildKnockMessage,
  buildPassMessage,
  computeDoorLogEntryHash,
  createDoorLogId,
  doorChallengeStorageKey,
  isValidDoorAddress,
  normalizeAddress,
  parseDoorAttestationKey,
  parseKnockMessage,
  parsePassMessage,
  signDoorAttestation,
  verifyDoorAttestation,
  verifyDoorLogChain,
} from '@/lib/doors/crypto';
import {
  DOOR_GENESIS_PREV_HASH,
  type DoorKnockFields,
  type DoorPassFields,
  type DoorVisitLogEntry,
  type DoorVisitLogHashedFields,
} from '@/lib/doors/types';

const FAKE_OWNER = 'bc1qfakeowner000000000000000000000000000001';
const FAKE_VISITOR = 'bc1qfakeguest000000000000000000000000000003';
const FAKE_BASE58 = '1FakeBase58Addr111111111111111111';
const FAKE_NONCE = 'ab'.repeat(32);

function makeChainRow(
  seq: number,
  prevHash: string,
  overrides: Partial<DoorVisitLogHashedFields> = {}
): DoorVisitLogEntry {
  const fields: DoorVisitLogHashedFields = {
    id: `01JFAKEULID00000000000000${seq}`,
    doorId: 'door_fake_001',
    blockHeight: 840000,
    parcelTxIndex: 7,
    seq,
    visitorAddress: FAKE_VISITOR,
    decision: 'allow',
    authMethod: 'allowlist',
    passId: null,
    passOwnerAddress: null,
    passSignature: null,
    knockMessage: `knock-${seq}`,
    visitorSignature: `FAKE_VISITOR_SIG_${seq}`,
    prevHash,
    occurredAt: `2026-12-09T12:00:0${seq}.000Z`,
    ...overrides,
  };
  return {
    ...fields,
    entryHash: computeDoorLogEntryHash(fields),
    serverSig: null,
    serverKid: null,
  };
}

describe('doors/crypto — address normalization', () => {
  it('lowercases bech32 addresses and preserves Base58 case', () => {
    const upper = FAKE_OWNER.toUpperCase();
    expect(normalizeAddress(`  ${upper}  `)).toBe(FAKE_OWNER);
    expect(addressesEqual(upper, FAKE_OWNER)).toBe(true);
    expect(normalizeAddress(FAKE_BASE58)).toBe(FAKE_BASE58);
    expect(addressesEqual(FAKE_BASE58, FAKE_BASE58.toLowerCase())).toBe(false);
  });

  it('rejects mixed-case bech32 and invalid address shapes', () => {
    expect(isValidDoorAddress(FAKE_OWNER)).toBe(true);
    expect(isValidDoorAddress(FAKE_OWNER.toUpperCase())).toBe(true);
    expect(isValidDoorAddress(FAKE_BASE58)).toBe(true);
    expect(isValidDoorAddress('Bc1qfakeowner000000000000000000000000000001')).toBe(false);
    expect(isValidDoorAddress('not-an-address')).toBe(false);
    expect(isValidDoorAddress(`${FAKE_OWNER}\nInjected: true`)).toBe(false);
  });
});

describe('doors/crypto — canonical knock message', () => {
  const baseFields: DoorKnockFields = {
    blockHeight: 840000,
    parcelTxIndex: 12,
    doorId: 'door_fake_001',
    visitorAddress: FAKE_VISITOR,
    nonce: FAKE_NONCE,
    issuedAt: '2026-12-09T12:00:00.000Z',
    expiresAt: '2026-12-09T12:05:00.000Z',
  };

  it('produces exact fixed-order LF-only canonical text and round-trips', () => {
    const text = buildKnockMessage({ ...baseFields, visitorAddress: FAKE_VISITOR.toUpperCase() });
    const expected = [
      'Block Genomics Door Knock v1',
      'Block: 840000',
      'Parcel: 12',
      'Door: door_fake_001',
      `Visitor: ${FAKE_VISITOR}`,
      `Nonce: ${FAKE_NONCE}`,
      'IssuedAt: 2026-12-09T12:00:00.000Z',
      'ExpiresAt: 2026-12-09T12:05:00.000Z',
    ].join('\n');

    expect(text).toBe(expected);
    expect(text.includes('\r')).toBe(false);
    expect(parseKnockMessage(text)).toEqual(baseFields);
  });

  it('rejects CRLF, reordered lines, extra lines, or malformed fields', () => {
    const valid = buildKnockMessage(baseFields);
    expect(parseKnockMessage(valid.replace(/\n/g, '\r\n'))).toBeNull();
    expect(parseKnockMessage(`${valid}\n`)).toBeNull();

    const lines = valid.split('\n');
    const swapped = [lines[0], lines[2], lines[1], ...lines.slice(3)].join('\n');
    expect(parseKnockMessage(swapped)).toBeNull();
    expect(parseKnockMessage(valid.replace(FAKE_NONCE, 'shortnonce'))).toBeNull();
  });

  it('binds challenge storage key to the exact knock message', () => {
    const msgA = buildKnockMessage(baseFields);
    const msgB = buildKnockMessage({ ...baseFields, doorId: 'door_fake_002' });
    expect(doorChallengeStorageKey(msgA)).toMatch(/^door\.enter:[0-9a-f]{64}$/);
    expect(doorChallengeStorageKey(msgA)).not.toBe(doorChallengeStorageKey(msgB));
  });
});

describe('doors/crypto — canonical pass message', () => {
  const passFields: DoorPassFields = {
    v: 1,
    blockHeight: 840000,
    parcelTxIndex: 12,
    doorId: 'door_fake_001',
    visitorAddress: FAKE_VISITOR,
    ownerAddress: FAKE_OWNER,
    passId: 'pass_fake_001',
    expiresAt: '2026-12-10T00:00:00.000Z',
  };

  it('produces exact fixed-order LF-only canonical text and round-trips', () => {
    const text = buildPassMessage({
      ...passFields,
      visitorAddress: FAKE_VISITOR.toUpperCase(),
      ownerAddress: FAKE_OWNER.toUpperCase(),
    });
    const expected = [
      'Block Genomics Door Pass v1',
      'Version: 1',
      'Block: 840000',
      'Parcel: 12',
      'Door: door_fake_001',
      `Visitor: ${FAKE_VISITOR}`,
      `Owner: ${FAKE_OWNER}`,
      'PassId: pass_fake_001',
      'ExpiresAt: 2026-12-10T00:00:00.000Z',
    ].join('\n');

    expect(text).toBe(expected);
    expect(text.includes('\r')).toBe(false);
    expect(parsePassMessage(text)).toEqual(passFields);
  });

  it('rejects CRLF, wrong version, or reordered fields', () => {
    const valid = buildPassMessage(passFields);
    expect(parsePassMessage(valid.replace(/\n/g, '\r\n'))).toBeNull();
    expect(parsePassMessage(valid.replace('Version: 1', 'Version: 2'))).toBeNull();
    const lines = valid.split('\n');
    expect(parsePassMessage([lines[0], lines[1], lines[3], lines[2], ...lines.slice(4)].join('\n'))).toBeNull();
  });
});

describe('doors/crypto — entryHash and hash-chain verification', () => {
  it('computes a deterministic SHA-256 entryHash sensitive to every field', () => {
    const row1 = makeChainRow(1, DOOR_GENESIS_PREV_HASH);
    expect(row1.entryHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(computeDoorLogEntryHash(row1)).toBe(row1.entryHash);

    const alteredDecision = computeDoorLogEntryHash({ ...row1, decision: 'deny' });
    const alteredPrev = computeDoorLogEntryHash({ ...row1, prevHash: 'sha256:' + 'f'.repeat(64) });
    expect(alteredDecision).not.toBe(row1.entryHash);
    expect(alteredPrev).not.toBe(row1.entryHash);
  });

  it('verifies a valid multi-row chain and an empty chain', () => {
    const r1 = makeChainRow(1, DOOR_GENESIS_PREV_HASH);
    const r2 = makeChainRow(2, r1.entryHash, { decision: 'deny', authMethod: 'denied' });
    const r3 = makeChainRow(3, r2.entryHash, {
      authMethod: 'owner_pass',
      passId: 'pass_fake_001',
      passOwnerAddress: FAKE_OWNER,
      passSignature: 'FAKE_OWNER_SIG',
    });

    expect(verifyDoorLogChain([])).toEqual({ ok: true, checked: 0, head: DOOR_GENESIS_PREV_HASH });
    expect(verifyDoorLogChain([r1, r2, r3])).toEqual({ ok: true, checked: 3, head: r3.entryHash });
    // Out-of-order input still sorts by seq and verifies.
    expect(verifyDoorLogChain([r3, r1, r2])).toEqual({ ok: true, checked: 3, head: r3.entryHash });
    // Windowed check from row 2 onward.
    expect(verifyDoorLogChain([r2, r3], { prevHash: r1.entryHash, seq: 2 })).toEqual({
      ok: true,
      checked: 2,
      head: r3.entryHash,
    });
  });

  it('fails when any row field is altered', () => {
    const r1 = makeChainRow(1, DOOR_GENESIS_PREV_HASH);
    const r2 = makeChainRow(2, r1.entryHash);
    const r3 = makeChainRow(3, r2.entryHash);

    const tamperedR2: DoorVisitLogEntry = { ...r2, decision: 'deny' };
    const result = verifyDoorLogChain([r1, tamperedR2, r3]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.brokenAt).toBe(2);
    }
  });

  it('fails when an altered middle row is re-hashed without updating subsequent links', () => {
    const r1 = makeChainRow(1, DOOR_GENESIS_PREV_HASH);
    const r2 = makeChainRow(2, r1.entryHash);
    const r3 = makeChainRow(3, r2.entryHash);

    const rehashedR2 = makeChainRow(2, r1.entryHash, { visitorAddress: FAKE_OWNER });
    const result = verifyDoorLogChain([r1, rehashedR2, r3]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.brokenAt).toBe(3);
    }
  });

  it('fails when the first row or a middle row is dropped', () => {
    const r1 = makeChainRow(1, DOOR_GENESIS_PREV_HASH);
    const r2 = makeChainRow(2, r1.entryHash);
    const r3 = makeChainRow(3, r2.entryHash);

    const missingMiddle = verifyDoorLogChain([r1, r3]);
    expect(missingMiddle.ok).toBe(false);
    if (!missingMiddle.ok) expect(missingMiddle.brokenAt).toBe(3);

    const missingFirst = verifyDoorLogChain([r2, r3]);
    expect(missingFirst.ok).toBe(false);
    if (!missingFirst.ok) expect(missingFirst.brokenAt).toBe(2);
  });

  it('generates ULIDs and signs/verifies optional Ed25519 server attestations', () => {
    const id = createDoorLogId(1_765_281_600_000);
    expect(id).toHaveLength(26);

    const fakeSeedHex = '11'.repeat(32);
    const key = parseDoorAttestationKey(fakeSeedHex);
    expect(key).not.toBeNull();
    const row = makeChainRow(1, DOOR_GENESIS_PREV_HASH);
    const sig = signDoorAttestation(key!.seed, row.entryHash);
    expect(verifyDoorAttestation(key!.publicKey, row.entryHash, sig)).toBe(true);
    expect(verifyDoorAttestation(key!.publicKey, 'sha256:' + '2'.repeat(64), sig)).toBe(false);
  });
});
