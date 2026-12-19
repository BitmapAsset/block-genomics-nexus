/**
 * `bg-event/1` — the pure half of the Living Block event spine.
 *
 * No prisma, no env, no Node-only imports: the server emitter
 * (`lib/block-events.ts`), the public routes, the tests and the offline checker
 * (`scripts/verify-event-proof.ts`) all hash and verify through this one module,
 * so "what the server stored" and "what a stranger re-checks" cannot drift.
 *
 * Three things make an event checkable by someone who does not trust us:
 *
 *   payloadHash  sha256 of `proofMessage`, the exact bytes that were signed:
 *                the owner's BIP-322 action message for wallet-signed writes,
 *                or the canonical payload for system events (ed25519).
 *   hash         sha256 of the canonical event body, which includes `prev`.
 *   prev         the previous event's `hash` on the same block (genesis: 64 zeros),
 *                so deleting or editing any row breaks every later link.
 *
 * Canonical JSON is `stableStringify` from `action-message.ts` (sorted keys),
 * the same serialisation the signed world-write body hash already uses.
 *
 * `payload` is NOT part of a public event. It is the allowlisted fact set
 * (`publicPayload` in `block-events.ts`) stored on the row so the server can
 * dedupe ("same holder re-verified today"). It is not served: neither the
 * events feed nor the proof route returns it. And for a wallet-signed event it
 * is not covered by anything a verifier checks: `payloadHash` is sha256 of the
 * signed action message (`proofMessage`), not of `payload`, so the stored
 * payload has no signature behind it. (For a system event `proofMessage` is
 * `systemProofMessage(block, kind, payload)`, so there it is covered through
 * the message.) Anything that starts serving `payload` must label it
 * unverified, or bind it into the hashed body first (a new format version).
 *
 * The one exception is the `world.*` kinds (`bg-world/1`, `lib/world/`): the
 * world manifest is a projection of their payloads, and their payloads ARE
 * covered. Session-path world events are system events, so the payload is in
 * `proofMessage` itself. Wallet-path world events sign an action message whose
 * `Body:` line is `hashBody(worldIntent(...))`, and the payload carries exactly
 * that intent's fields, so a verifier rebuilds the intent from the manifest
 * entry and the event's `actor.id` and compares the hash (docs/WORLD.md).
 */

import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { parseActionMessage, stableStringify } from './action-message';
import { verifyBip322 } from './bip322';
import { RETIRED_SYSTEM_KEYS, type RetiredSystemKey } from './bg-event-retired-keys';
import {
  BG_EVENT_PQ_CONTEXT,
  ML_DSA_65_ALG,
  decodePqPublicKey,
  decodePqSignature,
  encodeBase64,
  pqKeyId,
  signPq,
  verifyPq,
  type PqKeyPair,
} from './pq-sig';

export const BG_EVENT_FORMAT = 'bg-event/1';
export const BG_EVENT_PAYLOAD_FORMAT = 'bg-event-payload/1';
export const BG_EVENT_KEYS_FORMAT = 'bg-event-keys/1';

/** `prev` of the first event on a block. */
export const GENESIS_PREV = 'sha256:' + '0'.repeat(64);

export const SUMMARY_MAX = 140;
/** Upper bound on one event's canonical public JSON (spec §5.2: ≤ 2 KB). */
export const EVENT_MAX_BYTES = 2048;

export const BLOCK_EVENT_KINDS = [
  'build.placed',
  'build.changed',
  'build.removed',
  'deed.verified',
  'deed.moved',
  'guardian.registered',
  'guardian.status',
  'experience.listed',
  'experience.removed',
  'world.theme',
  'world.place',
  'world.remove',
] as const;
export type BlockEventKind = (typeof BLOCK_EVENT_KINDS)[number];

export type SignerScheme = 'bip322' | 'ed25519' | 'unsigned';

export interface EventActor {
  type: 'owner' | 'owner-session' | 'guardian' | 'system';
  id: string | null;
  handle: string | null;
}

export interface EventSigner {
  scheme: SignerScheme;
  /** BIP-322: the wallet address. ed25519: the system key id. unsigned: null. */
  address: string | null;
}

/** The fields the chain hash covers, in `bg-event/1` order. */
export interface HashedEvent {
  id: string;
  block: number;
  seq: number;
  kind: string;
  actor: EventActor;
  signer: EventSigner;
  summary: string;
  payloadHash: string;
  prev: string;
  ts: string; // ISO-8601 with milliseconds, UTC
}

/** The public body served by the events GET and broadcast later (L2). */
export interface PublicBlockEvent extends HashedEvent {
  format: typeof BG_EVENT_FORMAT;
  hash: string;
  proof: { url: string };
}

const utf8 = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(s: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]*$/.test(s) || s.length % 2 !== 0) return null;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function fromBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** `sha256:<hex>` of a UTF-8 string. Synchronous, so the hot path needs no await. */
export function sha256Tagged(input: string): string {
  return 'sha256:' + hex(sha256(utf8.encode(input)));
}

/** The exact object the chain hash is computed over. Field set is closed. */
export function hashedBody(e: HashedEvent): Record<string, unknown> {
  return {
    format: BG_EVENT_FORMAT,
    id: e.id,
    block: e.block,
    seq: e.seq,
    kind: e.kind,
    actor: { type: e.actor.type, id: e.actor.id, handle: e.actor.handle },
    signer: { scheme: e.signer.scheme, address: e.signer.address },
    summary: e.summary,
    payloadHash: e.payloadHash,
    prev: e.prev,
    ts: e.ts,
  };
}

export function eventHash(e: HashedEvent): string {
  return sha256Tagged(stableStringify(hashedBody(e)));
}

/**
 * The message a system (ed25519) event signs: the block, the kind and the
 * public facts, canonically serialised. Its sha256 is the event's payloadHash.
 */
export function systemProofMessage(block: number, kind: string, payload: Record<string, unknown>): string {
  return stableStringify({ format: BG_EVENT_PAYLOAD_FORMAT, block, kind, payload });
}

// ── Flat params (world placements) ───────────────────────────────────────

/** Limits for a placement's `params`: a small flat object of plain values. */
export const PARAMS_MAX_KEYS = 16;
export const PARAMS_MAX_BYTES = 1024;
export const PARAMS_MAX_STR = 64;
const PARAM_KEY_RE = /^[a-z][a-z0-9_]{0,23}$/;
// No control characters and no markup brackets in a param string.
const PARAM_STR_RE = /^[^\u0000-\u001f\u007f<>]*$/;

/**
 * The params a world placement may carry, or null when `v` breaks a rule: a
 * plain object, ≤ 16 keys matching `[a-z][a-z0-9_]{0,23}`, values finite
 * numbers, booleans or strings ≤ 64 chars without control characters or `<>`,
 * and ≤ 1 KB as canonical JSON. Never rewrites a value: anything that is not
 * already in shape is refused, so what was signed is what is stored.
 */
export function flatParams(v: unknown): Record<string, string | number | boolean> | null {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > PARAMS_MAX_KEYS) return null;
  const out: Record<string, string | number | boolean> = {};
  for (const [k, val] of entries) {
    if (!PARAM_KEY_RE.test(k)) return null;
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) return null;
    } else if (typeof val === 'string') {
      if (val.length > PARAMS_MAX_STR || !PARAM_STR_RE.test(val)) return null;
    } else if (typeof val !== 'boolean') {
      return null;
    }
    out[k] = val;
  }
  if (utf8.encode(stableStringify(out)).length > PARAMS_MAX_BYTES) return null;
  return out;
}

// ── Chain verification ────────────────────────────────────────────────────

export interface ChainRow extends HashedEvent {
  hash: string;
}

export type ChainResult =
  | { ok: true; checked: number; head: string }
  | { ok: false; checked: number; brokenAt: number; reason: string };

/**
 * Re-derive the chain over `rows` (any order; sorted by seq here).
 *
 * `from` lets a caller check a window: the expected `prev` and `seq` of the
 * first row. Without it the window must start at the genesis event (seq 1).
 */
export function verifyChain(rows: ChainRow[], from?: { prev: string; seq: number }): ChainResult {
  const sorted = [...rows].sort((a, b) => a.seq - b.seq);
  let expectPrev = from?.prev ?? GENESIS_PREV;
  let expectSeq = from?.seq ?? 1;
  let checked = 0;
  for (const r of sorted) {
    if (r.seq !== expectSeq) return { ok: false, checked, brokenAt: r.seq, reason: `gap: expected seq ${expectSeq}, found ${r.seq}` };
    if (r.prev !== expectPrev) return { ok: false, checked, brokenAt: r.seq, reason: 'prev does not match the previous event hash' };
    const recomputed = eventHash(r);
    if (recomputed !== r.hash) return { ok: false, checked, brokenAt: r.seq, reason: 'stored hash does not match the event body' };
    expectPrev = r.hash;
    expectSeq = r.seq + 1;
    checked++;
  }
  return { ok: true, checked, head: expectPrev };
}

// ── ULID ─────────────────────────────────────────────────────────────────

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** A ULID: 48-bit millisecond time + 80 random bits, Crockford base32. */
export function ulid(now: number = Date.now(), random: (n: number) => Uint8Array = randomBytes): string {
  let t = Math.floor(now);
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const bytes = random(10);
  let bits = 0;
  let acc = 0;
  let rand = '';
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      rand += CROCKFORD[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return time + rand;
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

// ── System key (ed25519) ─────────────────────────────────────────────────

export interface SystemKey {
  kid: string;
  seed: Uint8Array;
  publicKey: Uint8Array;
}

/**
 * Parse `BG_EVENT_SIGNING_KEY`: a 32-byte ed25519 seed as 64 hex chars or
 * base64. Anything else is null, and the caller runs unsigned rather than
 * inventing a key.
 */
export function parseSystemKey(raw: string | undefined | null): SystemKey | null {
  if (!raw) return null;
  const s = raw.trim();
  const seed = s.length === 64 ? fromHex(s) : fromBase64(s);
  if (!seed || seed.length !== 32) return null;
  const publicKey = ed25519.getPublicKey(seed);
  return { kid: keyId(publicKey), seed, publicKey };
}

/** Stable, public key id: `bg-sys-` + the first 16 hex chars of sha256(pubkey). */
export function keyId(publicKey: Uint8Array): string {
  return 'bg-sys-' + hex(sha256(publicKey)).slice(0, 16);
}

export function signEd25519(seed: Uint8Array, message: string): string {
  return toBase64(ed25519.sign(utf8.encode(message), seed));
}

export function verifyEd25519(publicKey: Uint8Array, message: string, signatureB64: string): boolean {
  const sig = fromBase64(signatureB64);
  if (!sig || sig.length !== 64) return false;
  try {
    return ed25519.verify(sig, utf8.encode(message), publicKey);
  } catch {
    return false;
  }
}

export interface PublishedKey {
  kid: string;
  /** `ed25519` (32-byte key, `bg-sys-` id) or `ML-DSA-65` (1,952-byte key, `bg-pq-` id). */
  alg: 'ed25519' | typeof ML_DSA_65_ALG;
  publicKey: string; // base64
  use: string;
  /** Set on a retired key: it verifies only events dated before this instant (ISO-8601). */
  retiredAt?: string;
}

/** The post-quantum part of the keys file. Omitted entirely while the feature is off. */
export interface PublishedPqOptions {
  /** The current ML-DSA-65 key (public half is published), or null. */
  key?: Pick<PqKeyPair, 'kid' | 'publicKey'> | null;
  /** Retired ML-DSA-65 keys: `{ kid, publicKey (base64, 1,952 bytes), retiredAt }`. */
  retired?: readonly RetiredSystemKey[];
  /** ISO-8601 UTC instant from which every event must carry `pqSig`. */
  requiredFrom?: string | null;
}

export interface PublishedKeysDocument {
  format: string;
  keys: PublishedKey[];
  /** Present once a cutover is published: events dated at or after it need `pqSig`. */
  pqRequiredFrom?: string;
}

/**
 * The keys file: the current system key (if any) plus every retired one with
 * its `retiredAt`, so a rotation never orphans an earlier attestation.
 * Public keys only.
 *
 * With `pq` (post-quantum signing configured) the ML-DSA-65 keys follow the
 * Ed25519 ones, and `pqRequiredFrom` is added when a cutover is set. Without
 * `pq` the document is exactly what it was before ML-DSA-65 existed.
 */
export function publishedKeys(
  key: SystemKey | null,
  retired: readonly RetiredSystemKey[] = RETIRED_SYSTEM_KEYS,
  pq?: PublishedPqOptions,
): PublishedKeysDocument {
  const use = 'bg-event/1 system signatures and event attestations';
  const current: PublishedKey[] = key ? [{ kid: key.kid, alg: 'ed25519', publicKey: toBase64(key.publicKey), use }] : [];
  const old: PublishedKey[] = retired
    .filter((r) => !key || r.kid !== key.kid)
    .map((r) => ({ kid: r.kid, alg: 'ed25519', publicKey: r.publicKey, use, retiredAt: r.retiredAt }));
  if (!pq) return { format: BG_EVENT_KEYS_FORMAT, keys: [...current, ...old] };

  const pqUse = 'bg-event/1 post-quantum event attestations';
  const pqKey = pq.key ?? null;
  const pqCurrent: PublishedKey[] = pqKey ? [{ kid: pqKey.kid, alg: ML_DSA_65_ALG, publicKey: encodeBase64(pqKey.publicKey), use: pqUse }] : [];
  const pqOld: PublishedKey[] = (pq.retired ?? [])
    .filter((r) => !pqKey || r.kid !== pqKey.kid)
    .map((r) => ({ kid: r.kid, alg: ML_DSA_65_ALG, publicKey: r.publicKey, use: pqUse, retiredAt: r.retiredAt }));
  const doc: PublishedKeysDocument = { format: BG_EVENT_KEYS_FORMAT, keys: [...current, ...old, ...pqCurrent, ...pqOld] };
  if (pq.requiredFrom) {
    if (!isCanonicalInstant(pq.requiredFrom)) throw new RangeError('pqRequiredFrom must be an ISO-8601 UTC instant (toISOString form)');
    doc.pqRequiredFrom = pq.requiredFrom;
  }
  return doc;
}

/** True for exactly the `Date.prototype.toISOString()` form, e.g. `2027-06-01T00:00:00.000Z`. */
export function isCanonicalInstant(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const t = Date.parse(s);
  return Number.isFinite(t) && new Date(t).toISOString() === s;
}

// ── Post-quantum attestation (ML-DSA-65, FIPS 204) ───────────────────────

/** The Ed25519 attestation a proof carries: the system key's signature over the event hash. */
export interface EventAttestation {
  kid: string;
  signature: string;
}

/** The second, post-quantum signature on a proof. Never part of the public event. */
export interface PqSignature {
  alg: typeof ML_DSA_65_ALG;
  /** `bg-pq-` + 16 hex: the ML-DSA-65 key in the keys file. */
  kid: string;
  /** base64 of the 3,309-byte ML-DSA-65 signature. */
  sig: string;
}

/**
 * The bytes `pqSig` signs: canonical JSON of the closed event body and the
 * Ed25519 attestation (key id and signature), UTF-8. Binding the body stops a
 * transplant to another event; binding the attestation ties the two
 * signatures together, so neither can be swapped on its own.
 */
export function pqAttestationBytes(e: HashedEvent, attestation: EventAttestation): Uint8Array {
  return utf8.encode(stableStringify({ attestation: { kid: attestation.kid, signature: attestation.signature }, event: hashedBody(e) }));
}

/** Sign `pqSig` for an event that already has its Ed25519 attestation. Throws on any failure. */
export function signEventPq(key: Pick<PqKeyPair, 'kid' | 'secretKey'>, e: HashedEvent, attestation: EventAttestation): PqSignature {
  const sig = signPq(key.secretKey, pqAttestationBytes(e, attestation), BG_EVENT_PQ_CONTEXT);
  return { alg: ML_DSA_65_ALG, kid: key.kid, sig: encodeBase64(sig) };
}

/** Check `pqSig` under a decoded ML-DSA-65 public key. Never throws. */
export function verifyEventPq(publicKey: Uint8Array, e: HashedEvent, attestation: EventAttestation, pqSig: PqSignature): boolean {
  if (pqSig.alg !== ML_DSA_65_ALG) return false;
  const sig = decodePqSignature(pqSig.sig);
  if (!sig) return false;
  return verifyPq(publicKey, pqAttestationBytes(e, attestation), sig, BG_EVENT_PQ_CONTEXT);
}

// ── Proof verification (the offline check) ───────────────────────────────

export interface EventProof {
  format: typeof BG_EVENT_FORMAT;
  event: PublicBlockEvent;
  scheme: SignerScheme;
  address: string | null;
  message: string;
  signature: string | null;
  payloadHash: string;
  attestation: { kid: string; signature: string } | null;
  /** The ML-DSA-65 signature next to the attestation; absent on events signed without it. */
  pqSig?: PqSignature;
}

export interface VerifyEventProofOptions {
  /**
   * A cutover the verifier pins itself (ISO-8601 UTC); overrides the keys
   * document's `pqRequiredFrom`.
   */
  pqRequiredFrom?: string;
}

export interface ProofCheck {
  /** True only for an authenticated proof: every check below passed. */
  ok: boolean;
  /** Same as `ok`; kept separate so integrity can never be read as authenticity. */
  authenticated: boolean;
  /** The hashes agree with each other. Proves nothing alone: anyone can recompute an unkeyed hash. */
  integrity: boolean;
  checks: Record<string, boolean>;
  reason?: string;
}

/** The signer schemes a proof can be authenticated under. Anything else never verifies. */
export const PROOF_SCHEMES = ['bip322', 'ed25519'] as const;

/** Which wallet actions may stand behind an event kind, by kind family. */
const WALLET_ACTION_PREFIX: Record<string, string> = {
  build: 'world.',
  world: 'world.',
  experience: 'experience.',
  guardian: 'guardian.',
};

/**
 * A wallet-signed message backs an event only when it is a canonical action
 * message naming the event's block, with an action of the event's kind family.
 * A challenge text names no block, so it never backs an event.
 */
export function walletMessageBindsEvent(message: string, block: number, kind: string): boolean {
  const parsed = parseActionMessage(message);
  if (!parsed || parsed.blockHeight !== block) return false;
  const prefix = WALLET_ACTION_PREFIX[kind.split('.')[0]];
  return !!prefix && parsed.action.startsWith(prefix);
}

/** A system-signed message backs an event only when it names the event's block and kind. */
export function systemMessageBindsEvent(message: string, block: number, kind: string): boolean {
  try {
    const m = JSON.parse(message) as { format?: unknown; block?: unknown; kind?: unknown } | null;
    return !!m && m.format === BG_EVENT_PAYLOAD_FORMAT && m.block === block && m.kind === kind;
  } catch {
    return false;
  }
}

/**
 * Re-verify a proof from `GET /api/v1/blocks/<h>/events/<id>/proof` with no
 * network and no trust in the server. `ok` is true only when ALL hold:
 *
 *   - the payload hash and the event hash re-derive (integrity);
 *   - the scheme is `bip322` or `ed25519` and matches the event's signer;
 *   - the signature verifies over the message under that scheme;
 *   - the message names the event's block and kind (and the wallet signer is
 *     the event's signer);
 *   - a system attestation over the full event hash verifies under a key in
 *     `keys`. A missing attestation fails ('attestation missing').
 *
 *
 * And the post-quantum signature, strict AND (both must hold, never either):
 *
 *   - when the proof carries `pqSig` (any value, even a malformed one), it must
 *     verify under an `ML-DSA-65` key in `keys` over `pqAttestationBytes` with
 *     the context `bg-event/1:pq-attest/1`;
 *   - when a cutover is known (`pqRequiredFrom` of the keys document, or the
 *     verifier's own option) and the event is dated at or after it, a missing
 *     `pqSig` fails ('pqSig required after cutover'). An unparseable cutover or
 *     event time fails closed.
 *
 * `keys` is the content of `/.well-known/bg-event-keys.json` (the whole
 * document or its `keys` list), fetched once and pinned by the verifier; it may
 * list previously published keys (rotation). A key with `retiredAt` counts only
 * for an event dated strictly before it.
 */
export function verifyEventProof(
  proof: EventProof,
  keysOrDoc: PublishedKey[] | PublishedKeysDocument = [],
  options: VerifyEventProofOptions = {},
): ProofCheck {
  const keys: PublishedKey[] = Array.isArray(keysOrDoc) ? keysOrDoc : Array.isArray(keysOrDoc?.keys) ? keysOrDoc.keys : [];
  // A cutover is "given" when the option or the document carries the key at all;
  // a given but null / non-string / non-canonical value fails closed, never "no cutover".
  const optGiven = !!options && Object.prototype.hasOwnProperty.call(options, 'pqRequiredFrom') && options.pqRequiredFrom !== undefined;
  const docGiven = !Array.isArray(keysOrDoc) && !!keysOrDoc && Object.prototype.hasOwnProperty.call(keysOrDoc, 'pqRequiredFrom') && keysOrDoc.pqRequiredFrom !== undefined;
  const cutoverGiven = optGiven || docGiven;
  const cutover: unknown = optGiven ? options.pqRequiredFrom : docGiven ? (keysOrDoc as PublishedKeysDocument).pqRequiredFrom : undefined;
  const checks: Record<string, boolean> = {};
  const e = proof.event;
  const eventAt = Date.parse(e.ts);
  const keyFor = (kid: string) => {
    const k = keys.find((x) => x.kid === kid);
    if (k?.retiredAt !== undefined) {
      const retiredAt = Date.parse(k.retiredAt);
      if (!Number.isFinite(retiredAt) || !Number.isFinite(eventAt) || eventAt >= retiredAt) return null;
    }
    const pub = k ? fromBase64(k.publicKey) : null;
    return pub && pub.length === 32 && keyId(pub) === kid ? pub : null;
  };
  const scheme = proof.scheme as string;
  const known = (PROOF_SCHEMES as readonly string[]).includes(scheme);
  const message = typeof proof.message === 'string' ? proof.message : '';

  checks.payloadHash = sha256Tagged(message) === proof.payloadHash && proof.payloadHash === e.payloadHash;
  checks.eventHash = eventHash(e) === e.hash;
  checks.scheme = known && scheme === e.signer.scheme;
  checks.signerMatches = proof.address === e.signer.address;

  if (scheme === 'bip322') {
    checks.signature = !!proof.address && !!proof.signature && verifyBip322(proof.address, message, proof.signature);
    checks.messageBinding = walletMessageBindsEvent(message, e.block, e.kind);
  } else if (scheme === 'ed25519') {
    const pub = proof.address ? keyFor(proof.address) : null;
    checks.signature = !!pub && !!proof.signature && verifyEd25519(pub, message, proof.signature);
    checks.messageBinding = systemMessageBindsEvent(message, e.block, e.kind);
  } else {
    checks.signature = false;
    checks.messageBinding = false;
  }

  if (proof.attestation) {
    const pub = keyFor(proof.attestation.kid);
    checks.attestation = !!pub && verifyEd25519(pub, e.hash, proof.attestation.signature);
  } else {
    checks.attestation = false;
  }

  // Post-quantum signature. `checks.pqSig` exists only when the proof carries
  // the field or a cutover requires it, so a classical-only proof checked
  // without a cutover reports exactly the checks it always did. Every time this
  // part compares must be a canonical instant (the server always writes one).
  const pqEventAt = isCanonicalInstant(e.ts) ? Date.parse(e.ts) : null;
  const pqKeyFor = (kid: string): Uint8Array | null => {
    const k = keys.find((x) => x.kid === kid && x.alg === ML_DSA_65_ALG);
    if (!k) return null;
    if (k.retiredAt !== undefined) {
      // Canonical instants only: `Date.parse` also accepts local-time and bare-year forms.
      if (!isCanonicalInstant(k.retiredAt) || pqEventAt === null || pqEventAt >= Date.parse(k.retiredAt)) return null;
    }
    const pub = decodePqPublicKey(k.publicKey);
    return pub && pqKeyId(pub) === kid ? pub : null;
  };
  const hasPq = Object.prototype.hasOwnProperty.call(proof, 'pqSig') && proof.pqSig !== undefined;
  let cutoverInvalid = false;
  let pqRequired = false;
  if (cutoverGiven) {
    if (!isCanonicalInstant(cutover) || pqEventAt === null) cutoverInvalid = true;
    else pqRequired = pqEventAt >= Date.parse(cutover);
  }
  if (hasPq) {
    const p = proof.pqSig as unknown;
    const shaped =
      !!p && typeof p === 'object' &&
      (p as PqSignature).alg === ML_DSA_65_ALG &&
      typeof (p as PqSignature).kid === 'string' &&
      typeof (p as PqSignature).sig === 'string';
    const att = proof.attestation;
    const pub = shaped ? pqKeyFor((p as PqSignature).kid) : null;
    checks.pqSig =
      !cutoverInvalid && shaped && !!pub && !!att &&
      typeof att.kid === 'string' && typeof att.signature === 'string' &&
      verifyEventPq(pub, e, att, p as PqSignature);
  } else if (pqRequired || cutoverInvalid) {
    checks.pqSig = false;
  }

  const integrity = checks.payloadHash && checks.eventHash;
  const failed = Object.entries(checks).find(([, v]) => !v);
  if (!failed) return { ok: true, authenticated: true, integrity, checks };
  const reason = !known
    ? `scheme '${scheme}' is not verifiable`
    : !proof.attestation
      ? 'attestation missing'
      : failed[0] === 'pqSig' && cutoverInvalid
        ? 'invalid pqRequiredFrom or event timestamp'
        : failed[0] === 'pqSig' && !hasPq
          ? 'pqSig required after cutover'
          : `${failed[0]} failed`;
  return { ok: false, authenticated: false, integrity, checks, reason };
}

// ── Summaries (server templates; never free text from an agent) ──────────

export interface SummaryFacts {
  objectType?: string;
  name?: string | null;
  count?: number;
  guardianName?: string | null;
  status?: string;
  experienceName?: string | null;
  theme?: string;
  asset?: string;
  parcel?: number;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** One sentence per kind, ≤ 140 chars. Names arrive already judged. */
export function summaryFor(kind: BlockEventKind, f: SummaryFacts = {}): string {
  const thing = f.name ? `“${clip(f.name, 40)}”` : f.objectType ? `a ${clip(f.objectType, 30)}` : 'an object';
  let s: string;
  switch (kind) {
    case 'build.placed':
      s = f.count && f.count > 1 ? `${plural(f.count, 'object')} placed` : `Placed ${thing}`;
      break;
    case 'build.changed':
      s = f.count && f.count > 1 ? `${plural(f.count, 'object')} changed` : `Changed ${thing}`;
      break;
    case 'build.removed':
      s = f.count && f.count > 1 ? `${plural(f.count, 'object')} removed` : `Removed ${thing}`;
      break;
    case 'deed.verified':
      s = 'Deed verified on Bitcoin';
      break;
    case 'deed.moved':
      s = 'The deed moved to a new holder';
      break;
    case 'guardian.registered':
      s = f.guardianName ? `${clip(f.guardianName, 60)} became this block’s guardian` : 'A guardian was registered on this block';
      break;
    case 'guardian.status':
      s = `${f.guardianName ? clip(f.guardianName, 60) : 'The guardian'} is now ${f.status ?? 'idle'}`;
      break;
    case 'experience.listed':
      s = f.experienceName ? `“${clip(f.experienceName, 60)}” listed on this block` : 'An experience was listed on this block';
      break;
    case 'experience.removed':
      s = f.experienceName ? `“${clip(f.experienceName, 60)}” removed from this block` : 'An experience was removed from this block';
      break;
    case 'world.theme':
      s = `World theme set to ${f.theme ? clip(f.theme, 20) : 'default'}`;
      break;
    case 'world.place':
      s = `Placed a ${f.asset ? clip(f.asset.replace(/_/g, ' '), 30) : 'structure'}${typeof f.parcel === 'number' ? ` on parcel ${f.parcel}` : ''}`;
      break;
    case 'world.remove':
      s = 'Removed a placement from the world';
      break;
  }
  return clip(s, SUMMARY_MAX);
}
