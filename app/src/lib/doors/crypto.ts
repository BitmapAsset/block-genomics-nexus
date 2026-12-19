/**
 * Pure cryptographic and canonicalization helpers for `bg-door/1`.
 *
 * - Canonical knock text and pass text (fixed field order, LF line endings only).
 * - Bitcoin address normalization (bech32 lowercase, Base58 case-preserved).
 * - SHA-256 `entryHash` over canonical JSON of the closed log row fields + `prevHash`.
 * - Hash-chain verifier that detects any altered, reordered, or dropped row.
 * - Optional Ed25519 attestation helpers over `entryHash`.
 *
 * No Prisma, no network, no side effects.
 */

import { stableStringify } from '@/lib/action-message';
import {
  parseSystemKey,
  sha256Tagged,
  signEd25519,
  ulid,
  verifyEd25519,
  type SystemKey,
} from '@/lib/block-event-core';
import {
  DOOR_CHALLENGE_PURPOSE,
  DOOR_FORMAT,
  DOOR_GENESIS_PREV_HASH,
  DOOR_KNOCK_HEADER,
  DOOR_PASS_HEADER,
  type DoorKnockFields,
  type DoorPassFields,
  type DoorVisitLogEntry,
  type DoorVisitLogHashedFields,
} from './types';

const CONTROL_OR_NEWLINE_RE = /[\r\n\u0000-\u001f\u007f]/;
const NON_NEG_INT_RE = /^(0|[1-9]\d*)$/;
const NONCE_HEX_RE = /^[0-9a-f]{64}$/;
const TOKEN_ID_RE = /^[^\s\u0000-\u001f\u007f]{1,128}$/;
const BITCOIN_ADDRESS_RE = /^(bc1[a-z0-9]{25,90}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/**
 * Normalize a Bitcoin address for canonical comparison and storage.
 * Bech32/bech32m (`bc1...` / `BC1...`) is lowercased; Base58 (`1...`, `3...`)
 * preserves case because Base58Check is case-sensitive.
 */
export function normalizeAddress(address: string): string {
  const trimmed = address.trim();
  if (/^bc1/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

/** Case-aware Bitcoin address equality using canonical normalization. */
export function addressesEqual(a: string, b: string): boolean {
  return normalizeAddress(a) === normalizeAddress(b);
}

/**
 * Validate a mainnet Bitcoin address shape (P2PKH, P2SH, P2WPKH/P2WSH/P2TR).
 * Rejects mixed-case bech32 per BIP-173/350 while accepting all-lower or all-upper.
 */
export function isValidDoorAddress(address: unknown): address is string {
  if (typeof address !== 'string') return false;
  const trimmed = address.trim();
  if (!trimmed || CONTROL_OR_NEWLINE_RE.test(trimmed)) return false;
  if (/^bc1/i.test(trimmed)) {
    const isAllLower = trimmed === trimmed.toLowerCase();
    const isAllUpper = trimmed === trimmed.toUpperCase();
    if (!isAllLower && !isAllUpper) return false;
  }
  return BITCOIN_ADDRESS_RE.test(normalizeAddress(trimmed));
}

function assertSingleLine(value: string, label: string): string {
  if (CONTROL_OR_NEWLINE_RE.test(value)) {
    throw new Error(`${label} must not contain control characters or newlines`);
  }
  return value;
}

function parseStrictNonNegInt(raw: string): number | null {
  if (!NON_NEG_INT_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n <= 2_147_483_647 ? n : null;
}

export function isValidIsoTimestamp(raw: string): boolean {
  if (!ISO_UTC_RE.test(raw)) return false;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return false;
  const iso = new Date(ms).toISOString();
  return iso === raw || iso.replace('.000Z', 'Z') === raw;
}

/**
 * Build the exact canonical knock text signed by a visitor via BIP-322.
 * Fixed field order, plain ASCII, LF (`\n`) line endings only.
 */
export function buildKnockMessage(fields: DoorKnockFields): string {
  if (!Number.isInteger(fields.blockHeight) || fields.blockHeight < 0) {
    throw new Error('blockHeight must be a non-negative integer');
  }
  if (!Number.isInteger(fields.parcelTxIndex) || fields.parcelTxIndex < 0) {
    throw new Error('parcelTxIndex must be a non-negative integer');
  }
  const doorId = assertSingleLine(fields.doorId, 'doorId');
  const visitor = assertSingleLine(normalizeAddress(fields.visitorAddress), 'visitorAddress');
  const nonce = assertSingleLine(fields.nonce, 'nonce');
  const issuedAt = assertSingleLine(fields.issuedAt, 'issuedAt');
  const expiresAt = assertSingleLine(fields.expiresAt, 'expiresAt');

  return [
    DOOR_KNOCK_HEADER,
    `Block: ${fields.blockHeight}`,
    `Parcel: ${fields.parcelTxIndex}`,
    `Door: ${doorId}`,
    `Visitor: ${visitor}`,
    `Nonce: ${nonce}`,
    `IssuedAt: ${issuedAt}`,
    `ExpiresAt: ${expiresAt}`,
  ].join('\n');
}

/**
 * Parse a canonical knock message, rejecting CRLF, reordered fields,
 * extra lines, or non-canonical values.
 */
export function parseKnockMessage(message: string): DoorKnockFields | null {
  if (typeof message !== 'string' || message.includes('\r')) return null;
  const lines = message.split('\n');
  if (lines.length !== 8 || lines[0] !== DOOR_KNOCK_HEADER) return null;

  const extract = (line: string, prefix: string): string | null =>
    line.startsWith(prefix) ? line.slice(prefix.length) : null;

  const blockRaw = extract(lines[1], 'Block: ');
  const parcelRaw = extract(lines[2], 'Parcel: ');
  const doorId = extract(lines[3], 'Door: ');
  const visitorAddress = extract(lines[4], 'Visitor: ');
  const nonce = extract(lines[5], 'Nonce: ');
  const issuedAt = extract(lines[6], 'IssuedAt: ');
  const expiresAt = extract(lines[7], 'ExpiresAt: ');

  if (
    blockRaw === null ||
    parcelRaw === null ||
    doorId === null ||
    visitorAddress === null ||
    nonce === null ||
    issuedAt === null ||
    expiresAt === null
  ) {
    return null;
  }

  const blockHeight = parseStrictNonNegInt(blockRaw);
  const parcelTxIndex = parseStrictNonNegInt(parcelRaw);
  if (blockHeight === null || parcelTxIndex === null) return null;
  if (!TOKEN_ID_RE.test(doorId)) return null;
  if (!isValidDoorAddress(visitorAddress)) return null;
  if (!NONCE_HEX_RE.test(nonce)) return null;
  if (!isValidIsoTimestamp(issuedAt) || !isValidIsoTimestamp(expiresAt)) return null;

  const parsed: DoorKnockFields = {
    blockHeight,
    parcelTxIndex,
    doorId,
    visitorAddress: normalizeAddress(visitorAddress),
    nonce,
    issuedAt,
    expiresAt,
  };

  return buildKnockMessage(parsed) === message ? parsed : null;
}

/**
 * Build the exact canonical pass text signed by the block owner via BIP-322.
 * Fixed field order, plain ASCII, LF (`\n`) line endings only.
 */
export function buildPassMessage(fields: DoorPassFields): string {
  if (fields.v !== 1) {
    throw new Error('Unsupported door pass version');
  }
  if (!Number.isInteger(fields.blockHeight) || fields.blockHeight < 0) {
    throw new Error('blockHeight must be a non-negative integer');
  }
  if (!Number.isInteger(fields.parcelTxIndex) || fields.parcelTxIndex < 0) {
    throw new Error('parcelTxIndex must be a non-negative integer');
  }
  const doorId = assertSingleLine(fields.doorId, 'doorId');
  const visitor = assertSingleLine(normalizeAddress(fields.visitorAddress), 'visitorAddress');
  const owner = assertSingleLine(normalizeAddress(fields.ownerAddress), 'ownerAddress');
  const passId = assertSingleLine(fields.passId, 'passId');
  const expiresAt = assertSingleLine(fields.expiresAt, 'expiresAt');

  return [
    DOOR_PASS_HEADER,
    `Version: ${fields.v}`,
    `Block: ${fields.blockHeight}`,
    `Parcel: ${fields.parcelTxIndex}`,
    `Door: ${doorId}`,
    `Visitor: ${visitor}`,
    `Owner: ${owner}`,
    `PassId: ${passId}`,
    `ExpiresAt: ${expiresAt}`,
  ].join('\n');
}

/**
 * Parse a canonical pass message, rejecting CRLF, reordered fields,
 * extra lines, or non-canonical values.
 */
export function parsePassMessage(message: string): DoorPassFields | null {
  if (typeof message !== 'string' || message.includes('\r')) return null;
  const lines = message.split('\n');
  if (lines.length !== 9 || lines[0] !== DOOR_PASS_HEADER) return null;

  const extract = (line: string, prefix: string): string | null =>
    line.startsWith(prefix) ? line.slice(prefix.length) : null;

  const versionRaw = extract(lines[1], 'Version: ');
  const blockRaw = extract(lines[2], 'Block: ');
  const parcelRaw = extract(lines[3], 'Parcel: ');
  const doorId = extract(lines[4], 'Door: ');
  const visitorAddress = extract(lines[5], 'Visitor: ');
  const ownerAddress = extract(lines[6], 'Owner: ');
  const passId = extract(lines[7], 'PassId: ');
  const expiresAt = extract(lines[8], 'ExpiresAt: ');

  if (
    versionRaw !== '1' ||
    blockRaw === null ||
    parcelRaw === null ||
    doorId === null ||
    visitorAddress === null ||
    ownerAddress === null ||
    passId === null ||
    expiresAt === null
  ) {
    return null;
  }

  const blockHeight = parseStrictNonNegInt(blockRaw);
  const parcelTxIndex = parseStrictNonNegInt(parcelRaw);
  if (blockHeight === null || parcelTxIndex === null) return null;
  if (!TOKEN_ID_RE.test(doorId) || !TOKEN_ID_RE.test(passId)) return null;
  if (!isValidDoorAddress(visitorAddress) || !isValidDoorAddress(ownerAddress)) return null;
  if (!isValidIsoTimestamp(expiresAt)) return null;

  const parsed: DoorPassFields = {
    v: 1,
    blockHeight,
    parcelTxIndex,
    doorId,
    visitorAddress: normalizeAddress(visitorAddress),
    ownerAddress: normalizeAddress(ownerAddress),
    passId,
    expiresAt,
  };

  return buildPassMessage(parsed) === message ? parsed : null;
}

/**
 * Derive the unique `Challenge.challenge` storage key for a door knock challenge.
 * Binding the key to the full canonical knock message prevents cross-door replay
 * or timestamp tampering against the shared `Challenge` table.
 */
export function doorChallengeStorageKey(knockMessage: string): string {
  const digest = sha256Tagged(knockMessage).slice('sha256:'.length);
  return `${DOOR_CHALLENGE_PURPOSE}:${digest}`;
}

/** Closed canonical object hashed into `DoorVisitLog.entryHash`. */
export function doorLogHashedBody(row: DoorVisitLogHashedFields): Record<string, unknown> {
  return {
    format: DOOR_FORMAT,
    id: row.id,
    doorId: row.doorId,
    blockHeight: row.blockHeight,
    parcelTxIndex: row.parcelTxIndex,
    seq: row.seq,
    visitorAddress: row.visitorAddress,
    decision: row.decision,
    authMethod: row.authMethod,
    passId: row.passId,
    passOwnerAddress: row.passOwnerAddress,
    passSignature: row.passSignature,
    knockMessage: row.knockMessage,
    visitorSignature: row.visitorSignature,
    prevHash: row.prevHash,
    occurredAt: row.occurredAt,
  };
}

/** Compute `sha256:<hex>` over canonical JSON of the visit log row fields + `prevHash`. */
export function computeDoorLogEntryHash(row: DoorVisitLogHashedFields): string {
  return sha256Tagged(stableStringify(doorLogHashedBody(row)));
}

export type DoorChainVerifyResult =
  | { ok: true; checked: number; head: string }
  | { ok: false; checked: number; brokenAt: number; reason: string };

/**
 * Verify a door's visit log hash chain.
 * Fails if any row is altered, has a mismatched `prevHash`, has a gap or
 * duplicate `seq`, belongs to a different door, or omits the genesis row when
 * `from` is not provided.
 */
export function verifyDoorLogChain(
  rows: readonly DoorVisitLogEntry[],
  from?: { prevHash: string; seq: number }
): DoorChainVerifyResult {
  const sorted = [...rows].sort((a, b) => a.seq - b.seq);
  let expectPrev = from?.prevHash ?? DOOR_GENESIS_PREV_HASH;
  let expectSeq = from?.seq ?? 1;
  let checked = 0;
  const expectedDoorId = sorted.length > 0 ? sorted[0].doorId : null;

  for (const row of sorted) {
    if (expectedDoorId !== null && row.doorId !== expectedDoorId) {
      return {
        ok: false,
        checked,
        brokenAt: row.seq,
        reason: 'doorId mismatch within door visit log chain',
      };
    }
    if (row.seq !== expectSeq) {
      return {
        ok: false,
        checked,
        brokenAt: row.seq,
        reason: `gap: expected seq ${expectSeq}, found ${row.seq}`,
      };
    }
    if (row.prevHash !== expectPrev) {
      return {
        ok: false,
        checked,
        brokenAt: row.seq,
        reason: 'prevHash does not match previous entryHash',
      };
    }
    const recomputed = computeDoorLogEntryHash(row);
    if (recomputed !== row.entryHash) {
      return {
        ok: false,
        checked,
        brokenAt: row.seq,
        reason: 'stored entryHash does not match row fields',
      };
    }
    expectPrev = row.entryHash;
    expectSeq = row.seq + 1;
    checked += 1;
  }

  return { ok: true, checked, head: expectPrev };
}

/** Generate a time-sortable ULID for a `DoorVisitLog` row. */
export function createDoorLogId(now?: number): string {
  return ulid(now);
}

/** Parse optional `BG_DOOR_ATTESTATION_KEY` (32-byte Ed25519 seed as 64 hex or base64). */
export function parseDoorAttestationKey(raw: string | undefined | null): SystemKey | null {
  return parseSystemKey(raw);
}

/** Sign `entryHash` with the optional server Ed25519 attestation key. */
export function signDoorAttestation(seed: Uint8Array, entryHash: string): string {
  return signEd25519(seed, entryHash);
}

/** Verify an Ed25519 server attestation signature over `entryHash`. */
export function verifyDoorAttestation(publicKey: Uint8Array, entryHash: string, signatureB64: string): boolean {
  return verifyEd25519(publicKey, entryHash, signatureB64);
}
