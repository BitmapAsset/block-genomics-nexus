/**
 * `lib/pq-sig.ts` against the official FIPS 204 known-answer vectors for
 * ML-DSA-65 (NIST ACVP, subset in `__tests__/fixtures/ml-dsa-65-acvp.json`,
 * source commit recorded in the file), plus key parsing, strict encodings,
 * hedged signing and a cross-check with the library called directly.
 *
 * Every seed below is made up for the test (repeated bytes); none is a real key.
 */

import { createHash } from 'crypto';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import vectors from '../fixtures/ml-dsa-65-acvp.json';
import {
  BG_EVENT_PQ_CONTEXT,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
  decodeBase64Strict,
  decodePqPublicKey,
  decodePqSeed,
  decodePqSignature,
  derivePqKeyPair,
  encodeBase64,
  parsePqKey,
  pqKeyId,
  signPq,
  verifyPq,
} from '@/lib/pq-sig';

const h = (s: string) => Uint8Array.from(Buffer.from(s, 'hex'));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const TEST_SEED = new Uint8Array(32).fill(0x31); // made-up test seed
const msg = new TextEncoder().encode('bg-event pq test message');

describe('FIPS 204 ML-DSA-65 known-answer vectors (NIST ACVP)', () => {
  it('the fixture names its source', () => {
    expect(vectors.source).toMatch(/ACVP-Server/);
    expect(vectors.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(vectors.parameterSet).toBe('ML-DSA-65');
  });

  it('keyGen: the seed gives the published public and secret key, byte for byte', () => {
    const [first, ...rest] = vectors.keyGen;
    const k = derivePqKeyPair(h(first.seed));
    expect(Buffer.from(k.publicKey).toString('hex').toUpperCase()).toBe(first.pk);
    expect(Buffer.from(k.secretKey).toString('hex').toUpperCase()).toBe(first.sk);
    expect(k.kid).toBe('bg-pq-' + sha(h(first.pk as string)).slice(0, 16));
    for (const v of rest) {
      const kk = derivePqKeyPair(h(v.seed));
      expect(sha(kk.publicKey)).toBe(v.pkSha256);
      expect(sha(kk.secretKey)).toBe(v.skSha256);
    }
  });

  it('sigGen: deterministic and hedged vectors give the published signature, which then verifies', () => {
    expect(vectors.sigGen.map((v) => v.deterministic).sort()).toEqual([false, true]);
    for (const v of vectors.sigGen) {
      const rnd = v.deterministic ? new Uint8Array(32) : h(v.rnd as string);
      const sig = signPq(h(v.sk), h(v.message), h(v.context), rnd);
      expect(Buffer.from(sig).toString('hex').toUpperCase()).toBe(v.signature);
      expect(verifyPq(h(v.pk), h(v.message), sig, h(v.context))).toBe(true);
    }
  });

  it('sigVer: the result equals testPassed for valid and modified vectors, never a throw', () => {
    expect(vectors.sigVer.some((v) => v.testPassed)).toBe(true);
    expect(vectors.sigVer.filter((v) => !v.testPassed).length).toBeGreaterThanOrEqual(3);
    for (const v of vectors.sigVer) {
      expect(verifyPq(h(v.pk), h(v.message), h(v.signature), h(v.context))).toBe(v.testPassed);
    }
  });
});

describe('our module agrees with the library called directly', () => {
  const k = derivePqKeyPair(TEST_SEED);

  it('a signature made here verifies with ml_dsa65.verify and our context', () => {
    const sig = signPq(k.secretKey, msg);
    const ctx = new TextEncoder().encode(BG_EVENT_PQ_CONTEXT);
    expect(ml_dsa65.verify(sig, msg, k.publicKey, { context: ctx })).toBe(true);
    // ... and not without the context, or with another one.
    expect(ml_dsa65.verify(sig, msg, k.publicKey)).toBe(false);
    expect(ml_dsa65.verify(sig, msg, k.publicKey, { context: new TextEncoder().encode('bg-event/2') })).toBe(false);
  });

  it('a signature made by the library with our context verifies here', () => {
    const sig = ml_dsa65.sign(msg, k.secretKey, { context: new TextEncoder().encode(BG_EVENT_PQ_CONTEXT) });
    expect(verifyPq(k.publicKey, msg, sig)).toBe(true);
  });

  it('keys derive like the library: same public key for the same seed', () => {
    expect(Buffer.from(k.publicKey).equals(Buffer.from(ml_dsa65.keygen(TEST_SEED).publicKey))).toBe(true);
    expect(k.publicKey).toHaveLength(ML_DSA_65_PUBLIC_KEY_BYTES);
    expect(k.kid).toMatch(/^bg-pq-[0-9a-f]{16}$/);
    expect(k.kid).toBe(pqKeyId(k.publicKey));
  });
});

describe('hedged signing', () => {
  it('two signatures of the same message differ, and both verify', () => {
    const k = derivePqKeyPair(TEST_SEED);
    const a = signPq(k.secretKey, msg);
    const b = signPq(k.secretKey, msg);
    expect(a).toHaveLength(ML_DSA_65_SIGNATURE_BYTES);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(verifyPq(k.publicKey, msg, a) && verifyPq(k.publicKey, msg, b)).toBe(true);
  });
});

describe('context', () => {
  const k = derivePqKeyPair(TEST_SEED);
  it('255 bytes is allowed; 256 throws when signing and is false when verifying', () => {
    const c255 = new Uint8Array(255).fill(0x61);
    const c256 = new Uint8Array(256).fill(0x61);
    expect(verifyPq(k.publicKey, msg, signPq(k.secretKey, msg, c255), c255)).toBe(true);
    expect(() => signPq(k.secretKey, msg, c256)).toThrow(RangeError);
    expect(verifyPq(k.publicKey, msg, signPq(k.secretKey, msg), c256)).toBe(false);
  });
  it('a wrong-length signature or key is false, not a throw', () => {
    const sig = signPq(k.secretKey, msg);
    expect(verifyPq(k.publicKey, msg, sig.subarray(0, 3308))).toBe(false);
    expect(verifyPq(k.publicKey.subarray(1), msg, sig)).toBe(false);
  });
});

describe('BG_EVENT_PQ_SIGNING_KEY parsing', () => {
  const hex = '31'.repeat(32);
  const b64 = Buffer.from(TEST_SEED).toString('base64');

  it('unset, empty or blank is absent (the feature is off)', () => {
    for (const v of [undefined, null, '', '   ', '\n']) expect(parsePqKey(v)).toEqual({ state: 'absent' });
  });

  it('64 hex and 44 base64 characters give the same key', () => {
    const a = parsePqKey(hex);
    const b = parsePqKey(` ${b64}\n`);
    expect(a.state).toBe('ready');
    expect(b.state).toBe('ready');
    if (a.state === 'ready' && b.state === 'ready') expect(a.key.kid).toBe(b.key.kid);
  });

  it('anything else that is set is invalid, never absent, and the reason never echoes the value', () => {
    const bad = ['not-a-seed', '31'.repeat(31), '31'.repeat(33), 'zz'.repeat(32), b64.replace(/=$/, ''), b64.slice(0, 20) + ' ' + b64.slice(21), Buffer.from(TEST_SEED).toString('base64url') + '_'];
    for (const v of bad) {
      const r = parsePqKey(v);
      expect(r.state).toBe('invalid');
      if (r.state === 'invalid') expect(r.reason).not.toContain(v.trim());
    }
  });

  it('a seed equal to the Ed25519 seed is invalid (the keys must be independent)', () => {
    const r = parsePqKey(hex, new Uint8Array(32).fill(0x31));
    expect(r).toEqual({ state: 'invalid', reason: expect.stringMatching(/Ed25519/) });
    expect(parsePqKey(hex, new Uint8Array(32).fill(0x7f)).state).toBe('ready');
  });
});

describe('strict encodings', () => {
  it('round-trips canonical base64 and refuses non-canonical forms', () => {
    const bytes = Uint8Array.from([1, 2, 3, 250, 251]);
    expect(decodeBase64Strict(encodeBase64(bytes))).toEqual(bytes);
    for (const s of ['AQID+vs', 'AQID+vs= ', 'AQID-_s=', 'AQID+vt=', ' AQID+vs=', 42]) expect(decodeBase64Strict(s)).toBeNull();
  });
  it('public keys and signatures must have their exact sizes', () => {
    const k = derivePqKeyPair(TEST_SEED);
    expect(decodePqPublicKey(encodeBase64(k.publicKey))).toEqual(k.publicKey);
    expect(decodePqPublicKey(encodeBase64(k.publicKey.subarray(1)))).toBeNull();
    expect(decodePqSignature(encodeBase64(new Uint8Array(3308)))).toBeNull();
    expect(decodePqSignature(encodeBase64(new Uint8Array(3309)))).toHaveLength(3309);
    expect(decodePqSeed('31'.repeat(32))).toEqual(TEST_SEED);
  });
});
