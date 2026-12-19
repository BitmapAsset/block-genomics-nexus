/**
 * The post-quantum signature on `bg-event/1` proofs (`pqSig`, ML-DSA-65), as a
 * verifier sees it through `verifyEventProof`: strict AND with the Ed25519
 * attestation, the cutover, malformed fields, transplants, the wrong context,
 * retired keys, and the keys document. Plus: with no post-quantum input the
 * keys document and the verdict are byte-for-byte what `origin/main` produced
 * (golden values captured by running the `origin/main` code; see GOLDEN).
 *
 * All seeds are made up for the test (repeated bytes); none is a real key.
 */

import {
  eventHash,
  parseSystemKey,
  pqAttestationBytes,
  publishedKeys,
  sha256Tagged,
  signEd25519,
  signEventPq,
  systemProofMessage,
  verifyEventProof,
  type EventProof,
  type HashedEvent,
  type PqSignature,
  type PublishedKey,
} from '@/lib/block-event-core';
import { derivePqKeyPair, encodeBase64, decodeBase64Strict, signPq } from '@/lib/pq-sig';
import { GOLDEN } from '../fixtures/block-event-pq-golden';

const ED = parseSystemKey('7f'.repeat(32))!; // made-up test seed
const ED2 = parseSystemKey('22'.repeat(32))!; // made-up test seed
const PQ = derivePqKeyPair(new Uint8Array(32).fill(0x41)); // made-up test seed
const PQ_OLD = derivePqKeyPair(new Uint8Array(32).fill(0x42)); // made-up test seed
const CUTOVER = '2027-06-01T00:00:00.000Z';

function event(over: Partial<HashedEvent> = {}): HashedEvent {
  const block = over.block ?? 718840;
  const kind = over.kind ?? 'deed.moved';
  const message = systemProofMessage(block, kind, { holder: 'bc1pnew' });
  return {
    id: '01JFAKEEVENT0000000000000A',
    block,
    seq: 3,
    kind,
    actor: { type: 'system', id: null, handle: null },
    signer: { scheme: 'ed25519', address: ED.kid },
    summary: 'The deed moved to a new holder',
    payloadHash: sha256Tagged(message),
    prev: 'sha256:' + 'ab'.repeat(32),
    ts: '2027-01-10T12:00:00.000Z',
    ...over,
  };
}

/** A classical proof (exactly what the server builds today), optionally with pqSig. */
function proofOf(e: HashedEvent, opts: { ed?: typeof ED; pq?: typeof PQ | null } = {}): EventProof {
  const ed = opts.ed ?? ED;
  const message = systemProofMessage(e.block, e.kind, { holder: 'bc1pnew' });
  const hash = eventHash(e);
  const attestation = { kid: ed.kid, signature: signEd25519(ed.seed, hash) };
  const proof: EventProof = {
    format: 'bg-event/1',
    event: { ...e, format: 'bg-event/1', hash, proof: { url: `/api/v1/blocks/${e.block}/events/${e.id}/proof` } },
    scheme: 'ed25519',
    address: ED.kid,
    message,
    signature: signEd25519(ED.seed, message),
    payloadHash: sha256Tagged(message),
    attestation,
  };
  if (opts.pq !== null) proof.pqSig = signEventPq(opts.pq ?? PQ, e, attestation);
  return proof;
}

const keysDoc = (extra: Parameters<typeof publishedKeys>[2] = {}) =>
  publishedKeys(ED, [], { key: PQ, ...extra });

function flipBase64Bit(b64: string, byte = 100): string {
  const bytes = decodeBase64Strict(b64)!;
  bytes[byte] ^= 0x01;
  return encodeBase64(bytes);
}

describe('feature off: byte-identical to origin/main', () => {
  it('the keys document of a key with no post-quantum input', () => {
    expect(JSON.stringify(publishedKeys(ED))).toBe(GOLDEN.keysDoc);
    expect(JSON.stringify(publishedKeys(null))).toBe(GOLDEN.keysDocEmpty);
  });

  it('a classical proof: same verdict, same checks, no pqSig check', () => {
    const p = proofOf(event(), { pq: null });
    expect('pqSig' in p).toBe(false);
    expect(JSON.stringify(p)).toBe(GOLDEN.classicProof);
    expect(JSON.stringify(verifyEventProof(p, publishedKeys(ED).keys))).toBe(GOLDEN.classicVerdict);
    // The keys document form and the list form give the same verdict.
    expect(JSON.stringify(verifyEventProof(p, publishedKeys(ED)))).toBe(GOLDEN.classicVerdict);
  });
});

describe('round trip', () => {
  it('a system event with both signatures verifies, and both are checked', () => {
    const r = verifyEventProof(proofOf(event()), keysDoc());
    expect(r).toMatchObject({ ok: true, authenticated: true, integrity: true, checks: { attestation: true, pqSig: true } });
  });

  it('pqSig has the published shape and size', () => {
    const p = proofOf(event()).pqSig!;
    expect(Object.keys(p).sort()).toEqual(['alg', 'kid', 'sig']);
    expect(p).toMatchObject({ alg: 'ML-DSA-65', kid: PQ.kid });
    expect(p.sig).toHaveLength(4412);
  });
});

describe('strict AND: either signature broken fails', () => {
  it('a flipped bit in pqSig.sig', () => {
    const p = proofOf(event());
    p.pqSig = { ...p.pqSig!, sig: flipBase64Bit(p.pqSig!.sig) };
    const r = verifyEventProof(p, keysDoc());
    expect(r).toMatchObject({ ok: false, authenticated: false, reason: 'pqSig failed', checks: { attestation: true, pqSig: false } });
  });

  it('a flipped bit in the Ed25519 attestation (pqSig untouched) fails both', () => {
    const p = proofOf(event());
    p.attestation = { ...p.attestation!, signature: flipBase64Bit(p.attestation!.signature, 5) };
    const r = verifyEventProof(p, keysDoc());
    expect(r).toMatchObject({ ok: false, reason: 'attestation failed', checks: { attestation: false, pqSig: false } });
  });

  it('a flipped bit in the event signature fails, the two attestations still hold', () => {
    const p = proofOf(event());
    p.signature = flipBase64Bit(p.signature!, 5);
    const r = verifyEventProof(p, keysDoc());
    expect(r).toMatchObject({ ok: false, reason: 'signature failed', checks: { signature: false, attestation: true, pqSig: true } });
  });

  it('without the ML-DSA-65 key in the keys list, a present pqSig fails (never ignored)', () => {
    const r = verifyEventProof(proofOf(event()), publishedKeys(ED).keys);
    expect(r).toMatchObject({ ok: false, reason: 'pqSig failed', checks: { attestation: true, pqSig: false } });
  });
});

describe('malformed pqSig fails closed, before or without a cutover', () => {
  const cases: Array<[string, unknown]> = [
    ['null', null],
    ['a string', 'x'],
    ['the pre-hash algorithm', { alg: 'HashML-DSA-65', kid: PQ.kid, sig: 'AA==' }],
    ['no kid', { alg: 'ML-DSA-65', sig: 'AA==' }],
    ['an unknown kid', { alg: 'ML-DSA-65', kid: 'bg-pq-0000000000000000', sig: 'AA==' }],
    ['a short signature', { alg: 'ML-DSA-65', kid: PQ.kid, sig: encodeBase64(new Uint8Array(3308)) }],
    ['non-canonical base64', { alg: 'ML-DSA-65', kid: PQ.kid, sig: ' ' }],
  ];
  it.each(cases)('%s', (_name, bad) => {
    const p = proofOf(event());
    (p as unknown as Record<string, unknown>).pqSig = bad;
    const r = verifyEventProof(p, keysDoc());
    expect(r.ok).toBe(false);
    expect(r.checks).toMatchObject({ attestation: true, pqSig: false });
  });
});

describe('cutover (pqRequiredFrom)', () => {
  const at = (ts: string) => event({ ts });

  it('after the cutover a stripped pqSig fails', () => {
    const p = proofOf(at('2027-06-01T00:00:01.000Z'));
    delete p.pqSig;
    const r = verifyEventProof(p, keysDoc({ requiredFrom: CUTOVER }));
    expect(r).toMatchObject({ ok: false, authenticated: false, reason: 'pqSig required after cutover', checks: { attestation: true, pqSig: false } });
  });

  it('an event dated exactly at the cutover needs pqSig', () => {
    const r = verifyEventProof(proofOf(at(CUTOVER), { pq: null }), keysDoc({ requiredFrom: CUTOVER }));
    expect(r).toMatchObject({ ok: false, reason: 'pqSig required after cutover' });
  });

  it('an event dated before the cutover without pqSig verifies as today, with no pqSig check', () => {
    const r = verifyEventProof(proofOf(at('2027-05-31T23:59:59.999Z'), { pq: null }), keysDoc({ requiredFrom: CUTOVER }));
    expect(r.ok).toBe(true);
    expect('pqSig' in r.checks).toBe(false);
  });

  it('after the cutover, an event with a valid pqSig verifies', () => {
    expect(verifyEventProof(proofOf(at('2027-07-01T00:00:00.000Z')), keysDoc({ requiredFrom: CUTOVER })).ok).toBe(true);
  });

  it('a verifier can pin its own cutover (it overrides the document)', () => {
    const p = proofOf(at('2027-07-01T00:00:00.000Z'), { pq: null });
    expect(verifyEventProof(p, keysDoc()).ok).toBe(true);
    expect(verifyEventProof(p, keysDoc(), { pqRequiredFrom: CUTOVER })).toMatchObject({ ok: false, reason: 'pqSig required after cutover' });
  });

  it('an unparseable cutover or event time fails closed, with or without pqSig', () => {
    const doc = { ...keysDoc(), pqRequiredFrom: 'not-a-timestamp' };
    for (const p of [proofOf(event()), proofOf(event(), { pq: null })]) {
      expect(verifyEventProof(p, doc)).toMatchObject({ ok: false, reason: 'invalid pqRequiredFrom or event timestamp', checks: { pqSig: false } });
    }
    const empty = { ...keysDoc(), pqRequiredFrom: '' };
    expect(verifyEventProof(proofOf(event(), { pq: null }), empty).ok).toBe(false);
    const badTs = proofOf(event());
    badTs.event = { ...badTs.event, ts: 'invalid-date' };
    expect(verifyEventProof(badTs, keysDoc({ requiredFrom: CUTOVER })).ok).toBe(false);
  });
});

describe('cutover and time values must be canonical instants (fail closed otherwise)', () => {
  const after = () => proofOf(event({ ts: '2027-07-01T00:00:00.000Z' }), { pq: null });

  it('pqRequiredFrom: null in the document or in the options is never "no cutover"', () => {
    const doc = { ...keysDoc(), pqRequiredFrom: null } as unknown as Parameters<typeof verifyEventProof>[1];
    expect(verifyEventProof(after(), doc)).toMatchObject({ ok: false, reason: 'invalid pqRequiredFrom or event timestamp' });
    expect(verifyEventProof(proofOf(event()), doc).ok).toBe(false);
    const opt = { pqRequiredFrom: null } as unknown as { pqRequiredFrom: string };
    expect(verifyEventProof(after(), keysDoc({ requiredFrom: CUTOVER }), opt).ok).toBe(false);
  });

  it.each<[string, unknown]>([
    ['local time without zone', '2027-06-01T00:00:00'],
    ['"0"', '0'],
    ['a bare year', '2020'],
    ['a number', 2020],
    ['an object', { toString: () => CUTOVER }],
  ])('a cutover given as %s fails closed', (_n, cutover) => {
    const doc = { ...keysDoc(), pqRequiredFrom: cutover } as unknown as Parameters<typeof verifyEventProof>[1];
    expect(verifyEventProof(after(), doc)).toMatchObject({ ok: false, checks: { pqSig: false } });
  });

  it.each(['2027-07-01T00:00:00', '2020', '2027-07-01T00:00:00Z'])('an event time %j with a cutover set fails closed', (ts) => {
    const p = proofOf(event({ ts }), { pq: null });
    expect(verifyEventProof(p, keysDoc({ requiredFrom: CUTOVER }))).toMatchObject({ ok: false, checks: { pqSig: false } });
  });

  it('a retired ML-DSA-65 key with a non-canonical retiredAt verifies nothing', () => {
    const retired = [{ kid: PQ_OLD.kid, publicKey: encodeBase64(PQ_OLD.publicKey), retiredAt: '2099-01-01' }];
    const p = proofOf(event(), { pq: PQ_OLD });
    expect(verifyEventProof(p, keysDoc({ retired })).checks).toMatchObject({ pqSig: false });
  });
});

describe('domain separation and transplants', () => {
  it.each(['', 'bg-event/2', 'bg-event/1:pq-attest/2', 'bg-door/1'])('a signature under the context %j fails', (ctx) => {
    const p = proofOf(event());
    const sig = signPq(PQ.secretKey, pqAttestationBytes(event(), p.attestation!), ctx);
    p.pqSig = { alg: 'ML-DSA-65', kid: PQ.kid, sig: encodeBase64(sig) };
    expect(verifyEventProof(p, keysDoc()).checks).toMatchObject({ attestation: true, pqSig: false });
  });

  it.each<[string, Partial<HashedEvent>]>([
    ['seq', { seq: 4 }],
    ['summary', { summary: 'Deed verified on Bitcoin' }],
    ['prev', { prev: 'sha256:' + 'cd'.repeat(32) }],
    ['ts', { ts: '2027-01-10T12:00:00.001Z' }],
    ['id', { id: '01JFAKEEVENT0000000000000B' }],
    ['actor', { actor: { type: 'owner', id: 'bc1pholder', handle: null } }],
  ])('pqSig moved to an event differing only in %s fails', (_f, change) => {
    const a = proofOf(event());
    const b = proofOf(event(change));
    b.pqSig = a.pqSig;
    expect(verifyEventProof(b, keysDoc()).checks).toMatchObject({ attestation: true, pqSig: false });
  });

  it('swapping the Ed25519 attestation for another valid one (second listed key) breaks pqSig', () => {
    const p = proofOf(event());
    p.attestation = { kid: ED2.kid, signature: signEd25519(ED2.seed, p.event.hash) };
    const keys = [...keysDoc().keys, ...publishedKeys(ED2, []).keys];
    const r = verifyEventProof(p, keys);
    expect(r.checks).toMatchObject({ attestation: true, pqSig: false });
    expect(r.ok).toBe(false);
  });

  it('a pqSig from another event cannot be moved even with its classical attestation', () => {
    const a = proofOf(event());
    const b = proofOf(event({ seq: 9 }));
    b.attestation = a.attestation;
    b.pqSig = a.pqSig;
    expect(verifyEventProof(b, keysDoc()).ok).toBe(false);
  });
});

describe('key lookup and rotation', () => {
  const retiredAt = '2027-01-15T00:00:00.000Z';
  const retired = [{ kid: PQ_OLD.kid, publicKey: encodeBase64(PQ_OLD.publicKey), retiredAt }];

  it('a retired ML-DSA-65 key verifies events dated before retiredAt', () => {
    const p = proofOf(event({ ts: '2027-01-14T23:59:59.999Z' }), { pq: PQ_OLD });
    expect(verifyEventProof(p, keysDoc({ retired })).checks).toMatchObject({ pqSig: true });
    expect(verifyEventProof(p, keysDoc({ retired })).ok).toBe(true);
  });

  it('and not events dated at or after it', () => {
    for (const ts of [retiredAt, '2027-01-16T00:00:00.000Z']) {
      const r = verifyEventProof(proofOf(event({ ts }), { pq: PQ_OLD }), keysDoc({ retired }));
      expect(r).toMatchObject({ ok: false, checks: { pqSig: false } });
    }
  });

  it('both keys rotated: old events under the old pair and new events under the new pair verify', () => {
    const oldEdRetired = [{ kid: ED2.kid, publicKey: Buffer.from(ED2.publicKey).toString('base64'), retiredAt }];
    const doc = publishedKeys(ED, oldEdRetired, { key: PQ, retired });
    const old = proofOf(event({ ts: '2027-01-01T00:00:00.000Z' }), { ed: ED2, pq: PQ_OLD });
    const fresh = proofOf(event({ ts: '2027-02-01T00:00:00.000Z' }), { pq: PQ });
    expect(verifyEventProof(old, doc).ok).toBe(true);
    expect(verifyEventProof(fresh, doc).ok).toBe(true);
  });

  it('the classical lookup never uses an ML-DSA-65 entry: a 1,952-byte key under the attestation kid is refused', () => {
    // Worst case for the kept Ed25519 lookup (it finds by kid and ignores alg): an entry that carries the
    // attestation's own kid but the ML-DSA-65 public key. The Ed25519 path needs 32 bytes whose id is the kid.
    const forged: PublishedKey[] = [{ kid: ED.kid, alg: 'ML-DSA-65', publicKey: encodeBase64(PQ.publicKey), use: 'x' }];
    const p = proofOf(event(), { pq: null });
    expect(verifyEventProof(p, forged)).toMatchObject({ ok: false, checks: { signature: false, attestation: false } });
    // And an ML-DSA-65 entry under its own bg-pq- id can never be named by an Ed25519 attestation.
    p.attestation = { kid: PQ.kid, signature: p.attestation!.signature };
    expect(verifyEventProof(p, keysDoc()).checks).toMatchObject({ attestation: false });
  });

  it('pqSig is checked only under an entry labelled ML-DSA-65, and a 32-byte key never passes as one', () => {
    const doc = keysDoc();
    // The ML-DSA-65 key relabelled ed25519: no ML-DSA-65 entry left, pqSig fails.
    const pqAsEd = doc.keys.map((k): PublishedKey => (k.kid === PQ.kid ? { ...k, alg: 'ed25519' } : k));
    expect(verifyEventProof(proofOf(event()), pqAsEd)).toMatchObject({ ok: false, checks: { pqSig: false } });
    // The Ed25519 key relabelled ML-DSA-65 and named by pqSig: the 32-byte key is refused.
    const edAsPq = doc.keys.map((k): PublishedKey => (k.kid === ED.kid ? { ...k, alg: 'ML-DSA-65' } : k));
    const p = proofOf(event());
    p.pqSig = { ...p.pqSig!, kid: ED.kid };
    expect(verifyEventProof(p, edAsPq)).toMatchObject({ ok: false, checks: { pqSig: false } });
  });
});

describe('keys document', () => {
  it('lists the Ed25519 keys first, then the ML-DSA-65 keys; the cutover when set; never a secret', () => {
    const retiredPq = [
      { kid: PQ_OLD.kid, publicKey: encodeBase64(PQ_OLD.publicKey), retiredAt: '2027-01-15T00:00:00.000Z' },
      { kid: PQ.kid, publicKey: encodeBase64(PQ.publicKey), retiredAt: '2027-01-15T00:00:00.000Z' }, // the active one again
    ];
    const doc = publishedKeys(ED, [], { key: PQ, retired: retiredPq, requiredFrom: CUTOVER });
    expect(doc.format).toBe('bg-event-keys/1');
    expect(doc.pqRequiredFrom).toBe(CUTOVER);
    expect(doc.keys.map((k) => [k.alg, k.kid, k.retiredAt ?? null])).toEqual([
      ['ed25519', ED.kid, null],
      ['ML-DSA-65', PQ.kid, null],
      ['ML-DSA-65', PQ_OLD.kid, '2027-01-15T00:00:00.000Z'],
    ]);
    expect(doc.keys[1].publicKey).toHaveLength(2604);
    expect(doc.keys[1].use).toBe('bg-event/1 post-quantum event attestations');
    const json = JSON.stringify(doc);
    for (const secret of [Buffer.from(PQ.secretKey).toString('base64'), Buffer.from(PQ.secretKey).toString('hex'), '41'.repeat(32), Buffer.from(new Uint8Array(32).fill(0x41)).toString('base64')]) {
      expect(json).not.toContain(secret);
    }
  });

  it('no cutover key while none is set; an unparseable cutover throws', () => {
    expect('pqRequiredFrom' in publishedKeys(ED, [], { key: PQ })).toBe(false);
    expect(() => publishedKeys(ED, [], { key: PQ, requiredFrom: '2027-06-01' })).toThrow(RangeError);
  });

  it('a verifier written before ML-DSA-65 (Ed25519 lookup only) still accepts the new document and proof', () => {
    // The pre-PR lookup: find by kid, 32-byte key whose id matches. ML-DSA-65 entries never match it.
    const p: PqSignature = proofOf(event()).pqSig!;
    expect(p.kid.startsWith('bg-pq-')).toBe(true);
    const classicalOnly = verifyEventProof({ ...proofOf(event()), pqSig: undefined }, keysDoc().keys);
    expect(classicalOnly.ok).toBe(true);
  });
});
