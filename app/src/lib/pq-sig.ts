/**
 * ML-DSA-65 (FIPS 204) for `bg-event/1`: the post-quantum half of an event's
 * attestation. The Ed25519 attestation stays exactly as it was; this module
 * makes the second signature that sits next to it (`pqSig` on a proof).
 *
 * Pure: no I/O, no env, no Node-only globals. The server emitter, the proof
 * check (`verifyEventProof` in `block-event-core.ts`) and the offline checker
 * all go through here, so there is one place that talks to the library.
 *
 * Library: `@noble/post-quantum` 0.8.0, pinned exactly. It is pre-1.0, has not
 * been independently audited and does not claim constant-time execution. That
 * is why it is only ever used NEXT TO Ed25519 with strict AND verification:
 * a bug here can make a proof fail, never make a forged one pass.
 *
 * Pure ML-DSA only (never the pre-hash variant HashML-DSA), hedged signing (the
 * library draws 32 fresh random bytes per signature when no `extraEntropy` is
 * given), and a fixed context string for domain separation.
 */

import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { sha256 } from '@noble/hashes/sha256';

export const ML_DSA_65_ALG = 'ML-DSA-65' as const;

/** FIPS 204 Table 2 sizes for ML-DSA-65. */
export const ML_DSA_65_SEED_BYTES = 32;
export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SECRET_KEY_BYTES = 4032;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
/** FIPS 204 caps the context string at 255 bytes. */
export const ML_DSA_CONTEXT_MAX_BYTES = 255;

/** Key ids of post-quantum event keys: `bg-pq-` + 16 hex of sha256(publicKey). */
export const PQ_KEY_ID_PREFIX = 'bg-pq-';
/** Domain separation for event attestations (22 ASCII bytes). */
export const BG_EVENT_PQ_CONTEXT = 'bg-event/1:pq-attest/1';

export interface PqKeyPair {
  kid: string;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export type PqKeyState =
  | { state: 'absent' }
  | { state: 'ready'; key: PqKeyPair }
  | { state: 'invalid'; reason: string };

const utf8 = new TextEncoder();
const CANONICAL_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHexStrict(s: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]*$/.test(s) || s.length % 2 !== 0) return null;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export function encodeBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * RFC 4648 base64, canonical only: no whitespace, no URL alphabet, correct
 * padding, zero unused bits (re-encoding must give the same string back).
 */
export function decodeBase64Strict(s: unknown): Uint8Array | null {
  if (typeof s !== 'string' || !CANONICAL_BASE64_RE.test(s)) return null;
  try {
    const out = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    return encodeBase64(out) === s ? out : null;
  } catch {
    return null;
  }
}

/** A 32-byte seed from 64 hex characters or 44 characters of canonical base64 (outer whitespace trimmed). */
export function decodePqSeed(raw: string): Uint8Array | null {
  const s = raw.trim();
  const bytes = s.length === 64 ? fromHexStrict(s) : s.length === 44 ? decodeBase64Strict(s) : null;
  return bytes && bytes.length === ML_DSA_65_SEED_BYTES ? bytes : null;
}

export function decodePqPublicKey(b64: unknown): Uint8Array | null {
  if (typeof b64 !== 'string' || b64.length !== 2604) return null; // 1,952 bytes in canonical base64
  const bytes = decodeBase64Strict(b64);
  return bytes && bytes.length === ML_DSA_65_PUBLIC_KEY_BYTES ? bytes : null;
}

export function decodePqSignature(b64: unknown): Uint8Array | null {
  if (typeof b64 !== 'string' || b64.length !== 4412) return null; // 3,309 bytes in canonical base64
  const bytes = decodeBase64Strict(b64);
  return bytes && bytes.length === ML_DSA_65_SIGNATURE_BYTES ? bytes : null;
}

/** `bg-pq-` + the first 16 hex chars of sha256(publicKey). */
export function pqKeyId(publicKey: Uint8Array): string {
  return PQ_KEY_ID_PREFIX + hex(sha256(publicKey)).slice(0, 16);
}

function contextBytes(context: string | Uint8Array): Uint8Array {
  const bytes = typeof context === 'string' ? utf8.encode(context) : context;
  if (bytes.length > ML_DSA_CONTEXT_MAX_BYTES) throw new RangeError(`ML-DSA context over ${ML_DSA_CONTEXT_MAX_BYTES} bytes`);
  return bytes;
}

/** FIPS 204 ML-DSA.KeyGen from a 32-byte seed. Throws on a wrong seed length or unexpected output sizes. */
export function derivePqKeyPair(seed: Uint8Array): PqKeyPair {
  if (seed.length !== ML_DSA_65_SEED_BYTES) throw new RangeError('ML-DSA-65 seed must be 32 bytes');
  const { publicKey, secretKey } = ml_dsa65.keygen(Uint8Array.from(seed));
  if (publicKey.length !== ML_DSA_65_PUBLIC_KEY_BYTES || secretKey.length !== ML_DSA_65_SECRET_KEY_BYTES) {
    throw new Error('ML-DSA-65 keygen returned unexpected sizes');
  }
  return { kid: pqKeyId(publicKey), publicKey, secretKey };
}

/**
 * Read `BG_EVENT_PQ_SIGNING_KEY`. Unset or blank is `absent` (the feature is
 * off). Anything else that is not a usable 32-byte seed is `invalid`, never
 * `absent`: a set but broken key must stop publishing, not fall back to
 * Ed25519 alone. A seed equal to the Ed25519 seed is invalid too (the two keys
 * must be independent). The reason never contains key material.
 */
export function parsePqKey(raw: string | undefined | null, ed25519Seed?: Uint8Array | null): PqKeyState {
  if (raw === undefined || raw === null || raw.trim() === '') return { state: 'absent' };
  const seed = decodePqSeed(raw);
  if (!seed) return { state: 'invalid', reason: 'not a 32-byte seed (64 hex characters or 44 base64 characters)' };
  if (ed25519Seed && sameBytes(seed, ed25519Seed)) return { state: 'invalid', reason: 'equal to the Ed25519 seed; the two keys must be independent' };
  try {
    return { state: 'ready', key: derivePqKeyPair(seed) };
  } catch {
    return { state: 'invalid', reason: 'ML-DSA-65 key derivation failed' };
  }
}

/**
 * ML-DSA-65 signature (3,309 bytes) over `msg` with `context`. Hedged, and
 * explicitly so: 32 fresh bytes from the platform CSPRNG are passed as the
 * FIPS 204 `rnd` on every call, independent of the library's default. `rnd`
 * exists only for the known-answer tests; production code never passes it.
 * Throws on any failure, so a caller can never store a half-made signature.
 */
export function signPq(secretKey: Uint8Array, msg: Uint8Array, context: string | Uint8Array = BG_EVENT_PQ_CONTEXT, rnd?: Uint8Array): Uint8Array {
  if (secretKey.length !== ML_DSA_65_SECRET_KEY_BYTES) throw new RangeError('ML-DSA-65 secret key must be 4032 bytes');
  if (rnd !== undefined && rnd.length !== 32) throw new RangeError('rnd must be 32 bytes');
  const entropy = rnd ?? globalThis.crypto.getRandomValues(new Uint8Array(32));
  const sig = ml_dsa65.sign(msg, secretKey, { context: contextBytes(context), extraEntropy: entropy });
  if (sig.length !== ML_DSA_65_SIGNATURE_BYTES) throw new Error('ML-DSA-65 signature has an unexpected size');
  return sig;
}

/** True only for a valid ML-DSA-65 signature. Never throws: wrong sizes or a bad context are `false`. */
export function verifyPq(publicKey: Uint8Array, msg: Uint8Array, signature: Uint8Array, context: string | Uint8Array = BG_EVENT_PQ_CONTEXT): boolean {
  if (publicKey.length !== ML_DSA_65_PUBLIC_KEY_BYTES || signature.length !== ML_DSA_65_SIGNATURE_BYTES) return false;
  try {
    return ml_dsa65.verify(signature, msg, publicKey, { context: contextBytes(context) }) === true;
  } catch {
    return false;
  }
}
