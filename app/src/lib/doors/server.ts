/**
 * Server-side logic for `bg-door/1`: feature-flag gate, input validation,
 * challenge issuance, atomic nonce consume, BIP-322 verification, live bitmap
 * ownership checks, transactional row-locked hash-chained visit logging, and
 * owner log verification.
 *
 * Security invariants:
 *   - Every route is gated behind `process.env.BG_DOOR_ENABLED === 'true'`.
 *   - Public door listing selects and returns geometry, label, enabled, and
 *     locked only — never `allowList`, `revokedPassIds`, `insidePayload`, or
 *     `policyOwnerAddress`.
 *   - `POST /open` fails closed on every check: signature (401), atomic nonce
 *     consume (401), live on-chain ownership (503 on outage / 403 on deny),
 *     and transactional row-locked `DoorVisitLog` insert (503 on any DB error,
 *     never returning `open: true`).
 */

import crypto from 'crypto';
import { NextResponse, type NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { sanitizeString } from '@/lib/api-helpers';
// The site's tolerant, fail-closed wrapper (base64, hex, base64url, wrapped), as /session/verify and /auth/verify use.
// It returns the signature that verified as standard base64; that one spelling is what the log stores and hashes.
import { verifiedBip322Signature } from '@/lib/bip322';
import { requireLiveBlockOwner } from '@/lib/ownership-gate';
import type { SystemKey } from '@/lib/block-event-core';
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
  signDoorAttestation,
  verifyDoorLogChain,
} from './crypto';
import {
  checkPassStatic,
  evaluateDoorPolicy,
  isVisitorOnAllowList,
  MAX_LOGGED_PASS_FIELD,
  type OwnershipAnswer,
} from './policy';
import {
  DEFAULT_DOOR_HEIGHT_M,
  DEFAULT_DOOR_WIDTH_M,
  DOOR_CHALLENGE_PURPOSE,
  DOOR_CHALLENGE_TTL_MS,
  DOOR_GENESIS_PREV_HASH,
  MAX_ALLOW_LIST_SIZE,
  MAX_DOORS_PER_BLOCK,
  MAX_ID_LENGTH,
  MAX_INSIDE_PAYLOAD_BYTES,
  MAX_LABEL_LENGTH,
  MAX_MESSAGE_LENGTH,
  MAX_REVOKED_PASS_IDS,
  MAX_SIGNATURE_LENGTH,
  toOwnerDoor,
  toPublicDoor,
  type DoorAuthMethod,
  type DoorChallengeData,
  type DoorDecision,
  type DoorReceipt,
  type DoorVisitLogDbRow,
  type DoorVisitLogEntry,
  type DoorVisitLogHashedFields,
  type OwnerDoor,
  type ParcelDoorPublicRow,
  type ParcelDoorRecord,
  type PublicDoor,
  type SignedDoorPass,
} from './types';

const TX_BUDGET_MS = 5_000;
const MAX_COORD_ABS = 1_000_000;
const MAX_DIMENSION_M = 100;
const MAX_PARCEL_TX_INDEX = 2_147_483_647;
const TOKEN_ID_RE = /^[^\s\u0000-\u001f\u007f]{1,128}$/;

export const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
};

export const PUBLIC_DOORS_CACHE = 'public, max-age=0, s-maxage=5';

// ── Feature flag & optional Ed25519 attestation key ──────────────────────

/** Strict feature gate: all door routes remain off unless `BG_DOOR_ENABLED === 'true'`. */
export function isDoorEnabled(): boolean {
  return process.env.BG_DOOR_ENABLED === 'true';
}

let cachedAttestationRaw: string | undefined;
let cachedAttestationKey: SystemKey | null = null;

function getDoorAttestationKey(): SystemKey | null {
  const raw = process.env.BG_DOOR_ATTESTATION_KEY;
  if (raw !== cachedAttestationRaw) {
    // Drop the old key first: if parsing the new value ever threw, no stale key would stay cached.
    cachedAttestationKey = null;
    cachedAttestationRaw = raw;
    cachedAttestationKey = parseDoorAttestationKey(raw);
    if (raw && !cachedAttestationKey) {
      // Never print the value: it is (meant to be) a private seed.
      console.warn('[doors] BG_DOOR_ATTESTATION_KEY is set but invalid; knocks are refused until it is fixed');
    }
  }
  return cachedAttestationKey;
}

/**
 * The public half of the door attestation key (kid and 32-byte public key), or
 * null when none is configured. Never the seed. For /.well-known/door-keys.json.
 */
export function doorAttestationPublicKey(): { kid: string; publicKey: Uint8Array } | null {
  const key = getDoorAttestationKey();
  return key ? { kid: key.kid, publicKey: key.publicKey } : null;
}

/**
 * Knocking needs the attestation key: every `DoorVisitLog` row is server-signed
 * when it is written, and the log is append-only, so a row written without a
 * signature could never be signed later. Without a valid key the challenge and
 * open steps refuse with 503 `attestation_unavailable`.
 */
export function isDoorKnockingAvailable(): boolean {
  return getDoorAttestationKey() !== null;
}

export const ATTESTATION_UNAVAILABLE = {
  ok: false as const,
  status: 503,
  error: 'Door visits cannot be server-signed right now, so knocking is unavailable',
  code: 'attestation_unavailable',
};

// ── Typed Prisma slice (compiles cleanly before and after prisma generate) ─

export interface DoorTx {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  doorVisitLog: {
    findFirst(args: {
      where: { doorId: string; seq?: number };
      orderBy?: { seq: 'asc' | 'desc' };
      select?: { seq: true; entryHash: true };
    }): Promise<{ seq: number; entryHash: string } | null>;
    create(args: {
      data: {
        id: string;
        doorId: string;
        blockHeight: number;
        parcelTxIndex: number;
        seq: number;
        visitorAddress: string;
        decision: string;
        authMethod: string;
        passId: string | null;
        passOwnerAddress: string | null;
        passSignature: string | null;
        knockMessage: string;
        visitorSignature: string;
        prevHash: string;
        entryHash: string;
        serverSig: string | null;
        serverKid: string | null;
        occurredAt: Date;
      };
    }): Promise<DoorVisitLogDbRow>;
  };
}

export interface DoorDb {
  parcelDoor: {
    findUnique(args: {
      where: { id: string };
      select?: Record<string, boolean>;
    }): Promise<ParcelDoorRecord | null>;
    findMany(args: {
      where: { blockHeight: number };
      orderBy?: { createdAt: 'asc' | 'desc' };
      take?: number;
      select?: Record<string, boolean>;
    }): Promise<ParcelDoorPublicRow[]>;
    count(args: { where: { blockHeight: number } }): Promise<number>;
    create(args: {
      data: {
        blockHeight: number;
        parcelTxIndex: number;
        label: string;
        policyOwnerAddress: string;
        allowList: string[];
        revokedPassIds: string[];
        insidePayload: string | null;
        posX: number;
        posY: number;
        posZ: number;
        rotY: number;
        widthM: number;
        heightM: number;
        enabled: boolean;
      };
    }): Promise<ParcelDoorRecord>;
    update(args: {
      where: { id: string };
      data: Record<string, unknown>;
    }): Promise<ParcelDoorRecord>;
  };
  doorVisitLog: {
    findFirst(args: {
      where: { doorId: string; seq?: number };
      orderBy?: { seq: 'asc' | 'desc' };
      select?: { seq: true; entryHash: true };
    }): Promise<{ seq: number; entryHash: string } | null>;
    findMany(args: {
      where: { doorId: string; seq?: { gt: number } | { lt: number } };
      orderBy: { seq: 'asc' | 'desc' };
      take: number;
    }): Promise<DoorVisitLogDbRow[]>;
  };
  challenge: {
    create(args: {
      data: {
        challenge: string;
        address: string | null;
        purpose: string | null;
        expiresAt: Date;
      };
    }): Promise<unknown>;
    updateMany(args: {
      where: {
        challenge: string;
        address?: string;
        purpose?: string;
        consumedAt: null;
        expiresAt: { gt: Date };
      };
      data: { consumedAt: Date };
    }): Promise<{ count: number }>;
  };
  $transaction<T>(
    fn: (tx: DoorTx) => Promise<T>,
    options?: { maxWait?: number; timeout?: number }
  ): Promise<T>;
}

function defaultDb(): DoorDb {
  return prisma as unknown as DoorDb;
}

// ── Standard `{ success, data | error }` envelope helpers ────────────────

export function doorSuccess<T>(
  data: T,
  status = 200,
  headers?: Record<string, string>
): NextResponse {
  return NextResponse.json({ success: true as const, data }, { status, headers });
}

export function doorError(
  message: string,
  status = 400,
  opts: { code?: string; headers?: Record<string, string> } = {}
): NextResponse {
  const headers: Record<string, string> = {
    ...NO_STORE_HEADERS,
    ...(status === 503 ? { 'Retry-After': '15' } : {}),
    ...(opts.headers ?? {}),
  };
  return NextResponse.json(
    {
      success: false as const,
      error: message,
      ...(opts.code ? { code: opts.code } : {}),
    },
    { status, headers }
  );
}

export function doorsDisabledWriteResponse(headers?: Record<string, string>): NextResponse {
  return doorError('Doors are not enabled', 503, { code: 'doors_disabled', headers });
}

export function isValidDoorId(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_ID_LENGTH && TOKEN_ID_RE.test(raw);
}

export async function parseJsonObject(req: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

// ── Field validation helpers ─────────────────────────────────────────────

type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

function readGeometryField(
  body: Record<string, unknown>,
  key: 'posX' | 'posY' | 'posZ' | 'rotY' | 'widthM' | 'heightM'
): unknown {
  if (body[key] !== undefined) return body[key];
  const geom = body.geometry;
  if (geom && typeof geom === 'object' && !Array.isArray(geom)) {
    return (geom as Record<string, unknown>)[key];
  }
  return undefined;
}

function validateCoord(raw: unknown, name: string, fallback: number): Validated<number> {
  if (raw === undefined) return { ok: true, value: fallback };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || Math.abs(raw) > MAX_COORD_ABS) {
    return { ok: false, error: `${name} must be a finite number within ±${MAX_COORD_ABS}` };
  }
  return { ok: true, value: raw };
}

function validateDimension(raw: unknown, name: string, fallback: number): Validated<number> {
  if (raw === undefined) return { ok: true, value: fallback };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > MAX_DIMENSION_M) {
    return { ok: false, error: `${name} must be a finite number in (0, ${MAX_DIMENSION_M}]` };
  }
  return { ok: true, value: raw };
}

function validateAllowList(raw: unknown): Validated<string[]> {
  if (!Array.isArray(raw)) return { ok: false, error: 'allowList must be an array of Bitcoin addresses' };
  if (raw.length > MAX_ALLOW_LIST_SIZE) {
    return { ok: false, error: `allowList may contain at most ${MAX_ALLOW_LIST_SIZE} addresses` };
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isValidDoorAddress(item)) {
      return { ok: false, error: 'allowList contains an invalid Bitcoin address' };
    }
    const addr = normalizeAddress(item);
    if (!seen.has(addr)) {
      seen.add(addr);
      normalized.push(addr);
    }
  }
  return { ok: true, value: normalized };
}

function validateRevokedPassIds(raw: unknown): Validated<string[]> {
  if (!Array.isArray(raw)) return { ok: false, error: 'revokedPassIds must be an array of pass IDs' };
  if (raw.length > MAX_REVOKED_PASS_IDS) {
    return { ok: false, error: `revokedPassIds may contain at most ${MAX_REVOKED_PASS_IDS} IDs` };
  }
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !TOKEN_ID_RE.test(item)) {
      return { ok: false, error: 'revokedPassIds contains an invalid passId' };
    }
    if (!seen.has(item)) {
      seen.add(item);
      clean.push(item);
    }
  }
  return { ok: true, value: clean };
}

function validateInsidePayload(raw: unknown): Validated<string | null> {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, error: 'insidePayload must be a string or null' };
  if (Buffer.byteLength(raw, 'utf8') > MAX_INSIDE_PAYLOAD_BYTES) {
    return { ok: false, error: `insidePayload exceeds ${MAX_INSIDE_PAYLOAD_BYTES} bytes` };
  }
  return { ok: true, value: raw };
}

function validateLabel(raw: unknown): Validated<string> {
  if (typeof raw !== 'string') return { ok: false, error: 'label must be a string' };
  const cleaned = sanitizeString(raw, MAX_LABEL_LENGTH);
  return { ok: true, value: cleaned || 'Door' };
}

// ── Public listing ───────────────────────────────────────────────────────

export type ServiceResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string; code?: string };

const PUBLIC_DOOR_SELECT = {
  id: true,
  blockHeight: true,
  parcelTxIndex: true,
  label: true,
  posX: true,
  posY: true,
  posZ: true,
  rotY: true,
  widthM: true,
  heightM: true,
  enabled: true,
} as const;

export async function listPublicDoors(
  blockHeight: number,
  db: DoorDb = defaultDb()
): Promise<ServiceResult<{ enabled: true; knockingAvailable: boolean; doors: PublicDoor[] }>> {
  try {
    const rows = await db.parcelDoor.findMany({
      where: { blockHeight },
      orderBy: { createdAt: 'asc' },
      take: MAX_DOORS_PER_BLOCK,
      select: { ...PUBLIC_DOOR_SELECT },
    });
    return {
      ok: true,
      status: 200,
      data: { enabled: true, knockingAvailable: isDoorKnockingAvailable(), doors: rows.map(toPublicDoor) },
    };
  } catch (err) {
    console.error('[doors] listPublicDoors failed:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Doors temporarily unavailable', code: 'service_unavailable' };
  }
}

// ── Owner create & patch ─────────────────────────────────────────────────

export async function createParcelDoor(
  input: { blockHeight: number; ownerAddress: string; body: Record<string, unknown> },
  db: DoorDb = defaultDb()
): Promise<ServiceResult<{ door: OwnerDoor }>> {
  const { blockHeight, ownerAddress, body } = input;

  const rawParcel = body.parcelTxIndex;
  if (
    typeof rawParcel !== 'number' ||
    !Number.isInteger(rawParcel) ||
    rawParcel < 0 ||
    rawParcel > MAX_PARCEL_TX_INDEX
  ) {
    return { ok: false, status: 400, error: 'parcelTxIndex must be a non-negative integer' };
  }

  const label = body.label !== undefined ? validateLabel(body.label) : { ok: true as const, value: 'Door' };
  if (!label.ok) return { ok: false, status: 400, error: label.error };

  const allowList =
    body.allowList !== undefined ? validateAllowList(body.allowList) : { ok: true as const, value: [] as string[] };
  if (!allowList.ok) return { ok: false, status: 400, error: allowList.error };

  const revokedPassIds =
    body.revokedPassIds !== undefined
      ? validateRevokedPassIds(body.revokedPassIds)
      : { ok: true as const, value: [] as string[] };
  if (!revokedPassIds.ok) return { ok: false, status: 400, error: revokedPassIds.error };

  const insidePayload =
    body.insidePayload !== undefined
      ? validateInsidePayload(body.insidePayload)
      : { ok: true as const, value: null as string | null };
  if (!insidePayload.ok) return { ok: false, status: 400, error: insidePayload.error };

  const posX = validateCoord(readGeometryField(body, 'posX'), 'posX', 0);
  if (!posX.ok) return { ok: false, status: 400, error: posX.error };
  const posY = validateCoord(readGeometryField(body, 'posY'), 'posY', 0);
  if (!posY.ok) return { ok: false, status: 400, error: posY.error };
  const posZ = validateCoord(readGeometryField(body, 'posZ'), 'posZ', 0);
  if (!posZ.ok) return { ok: false, status: 400, error: posZ.error };
  const rotY = validateCoord(readGeometryField(body, 'rotY'), 'rotY', 0);
  if (!rotY.ok) return { ok: false, status: 400, error: rotY.error };
  const widthM = validateDimension(readGeometryField(body, 'widthM'), 'widthM', DEFAULT_DOOR_WIDTH_M);
  if (!widthM.ok) return { ok: false, status: 400, error: widthM.error };
  const heightM = validateDimension(readGeometryField(body, 'heightM'), 'heightM', DEFAULT_DOOR_HEIGHT_M);
  if (!heightM.ok) return { ok: false, status: 400, error: heightM.error };

  const rawEnabled = body.enabled;
  if (rawEnabled !== undefined && typeof rawEnabled !== 'boolean') {
    return { ok: false, status: 400, error: 'enabled must be a boolean' };
  }
  const enabled: boolean = rawEnabled ?? true;

  try {
    const existingCount = await db.parcelDoor.count({ where: { blockHeight } });
    if (existingCount >= MAX_DOORS_PER_BLOCK) {
      return {
        ok: false,
        status: 409,
        error: `This block already has the maximum of ${MAX_DOORS_PER_BLOCK} doors`,
        code: 'too_many_doors',
      };
    }

    const created = await db.parcelDoor.create({
      data: {
        blockHeight,
        parcelTxIndex: rawParcel,
        label: label.value,
        policyOwnerAddress: normalizeAddress(ownerAddress),
        allowList: allowList.value,
        revokedPassIds: revokedPassIds.value,
        insidePayload: insidePayload.value,
        posX: posX.value,
        posY: posY.value,
        posZ: posZ.value,
        rotY: rotY.value,
        widthM: widthM.value,
        heightM: heightM.value,
        enabled,
      },
    });

    return { ok: true, status: 201, data: { door: toOwnerDoor(created) } };
  } catch (err) {
    console.error('[doors] createParcelDoor failed:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Failed to create door', code: 'service_unavailable' };
  }
}

export async function updateParcelDoor(
  input: { blockHeight: number; doorId: string; ownerAddress: string; body: Record<string, unknown> },
  db: DoorDb = defaultDb()
): Promise<ServiceResult<{ door: OwnerDoor }>> {
  const { blockHeight, doorId, ownerAddress, body } = input;
  const updates: Record<string, unknown> = {};
  let allowListUpdated = false;

  if (body.label !== undefined) {
    const v = validateLabel(body.label);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.label = v.value;
  }
  if (body.allowList !== undefined) {
    const v = validateAllowList(body.allowList);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.allowList = v.value;
    allowListUpdated = true;
  }
  if (body.revokedPassIds !== undefined) {
    const v = validateRevokedPassIds(body.revokedPassIds);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.revokedPassIds = v.value;
  }
  if (body.insidePayload !== undefined) {
    const v = validateInsidePayload(body.insidePayload);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.insidePayload = v.value;
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') {
      return { ok: false, status: 400, error: 'enabled must be a boolean' };
    }
    updates.enabled = body.enabled;
  }

  const rawPosX = readGeometryField(body, 'posX');
  if (rawPosX !== undefined) {
    const v = validateCoord(rawPosX, 'posX', 0);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.posX = v.value;
  }
  const rawPosY = readGeometryField(body, 'posY');
  if (rawPosY !== undefined) {
    const v = validateCoord(rawPosY, 'posY', 0);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.posY = v.value;
  }
  const rawPosZ = readGeometryField(body, 'posZ');
  if (rawPosZ !== undefined) {
    const v = validateCoord(rawPosZ, 'posZ', 0);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.posZ = v.value;
  }
  const rawRotY = readGeometryField(body, 'rotY');
  if (rawRotY !== undefined) {
    const v = validateCoord(rawRotY, 'rotY', 0);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.rotY = v.value;
  }
  const rawWidthM = readGeometryField(body, 'widthM');
  if (rawWidthM !== undefined) {
    const v = validateDimension(rawWidthM, 'widthM', DEFAULT_DOOR_WIDTH_M);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.widthM = v.value;
  }
  const rawHeightM = readGeometryField(body, 'heightM');
  if (rawHeightM !== undefined) {
    const v = validateDimension(rawHeightM, 'heightM', DEFAULT_DOOR_HEIGHT_M);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    updates.heightM = v.value;
  }

  if (Object.keys(updates).length === 0) {
    return { ok: false, status: 400, error: 'At least one updatable door field is required' };
  }

  try {
    const existing = await db.parcelDoor.findUnique({ where: { id: doorId } });
    if (!existing || existing.blockHeight !== blockHeight) {
      return { ok: false, status: 404, error: 'Door not found', code: 'not_found' };
    }

    // Security invariant: only bind `policyOwnerAddress` to the current owner
    // when they explicitly set `allowList` (or already match). A new buyer who
    // only edits `label` or `posX` must not accidentally re-activate the
    // previous owner's stale `allowList`.
    const normalizedOwner = normalizeAddress(ownerAddress);
    if (allowListUpdated || addressesEqual(existing.policyOwnerAddress, normalizedOwner)) {
      updates.policyOwnerAddress = normalizedOwner;
    }

    const updated = await db.parcelDoor.update({
      where: { id: doorId },
      data: updates,
    });

    return { ok: true, status: 200, data: { door: toOwnerDoor(updated) } };
  } catch (err) {
    console.error('[doors] updateParcelDoor failed:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Failed to update door', code: 'service_unavailable' };
  }
}

// ── Challenge issuance ───────────────────────────────────────────────────

export async function issueDoorChallenge(
  input: { blockHeight: number; doorId: string; visitorAddress: unknown; nowMs?: number },
  db: DoorDb = defaultDb()
): Promise<ServiceResult<DoorChallengeData>> {
  const { blockHeight, doorId, visitorAddress } = input;
  // A challenge that can never be opened is a dead end: refuse it while visits cannot be signed.
  if (!isDoorKnockingAvailable()) return { ...ATTESTATION_UNAVAILABLE };
  if (!isValidDoorAddress(visitorAddress)) {
    return { ok: false, status: 400, error: 'Valid Bitcoin visitorAddress is required' };
  }
  const normalizedVisitor = normalizeAddress(visitorAddress);

  try {
    const door = await db.parcelDoor.findUnique({ where: { id: doorId } });
    if (!door || door.blockHeight !== blockHeight) {
      return { ok: false, status: 404, error: 'Door not found', code: 'not_found' };
    }

    const nowMs = input.nowMs ?? Date.now();
    const issuedAt = new Date(nowMs);
    const expiresAt = new Date(nowMs + DOOR_CHALLENGE_TTL_MS);
    const nonce = crypto.randomBytes(32).toString('hex');

    const knockMessage = buildKnockMessage({
      blockHeight: door.blockHeight,
      parcelTxIndex: door.parcelTxIndex,
      doorId: door.id,
      visitorAddress: normalizedVisitor,
      nonce,
      issuedAt: issuedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    });

    await db.challenge.create({
      data: {
        challenge: doorChallengeStorageKey(knockMessage),
        address: normalizedVisitor,
        purpose: DOOR_CHALLENGE_PURPOSE,
        expiresAt,
      },
    });

    return {
      ok: true,
      status: 200,
      data: {
        nonce,
        knockMessage,
        purpose: DOOR_CHALLENGE_PURPOSE,
        doorId: door.id,
        blockHeight: door.blockHeight,
        parcelTxIndex: door.parcelTxIndex,
        visitorAddress: normalizedVisitor,
        issuedAt: issuedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      },
    };
  } catch (err) {
    console.error('[doors] issueDoorChallenge failed:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Challenge service unavailable', code: 'service_unavailable' };
  }
}

// ── Door open (verify, decide, lock + log transactionally, then answer) ──

/** A log row field Postgres could not store (control character or lone surrogate); names the field, never its value. */
class UnloggableRowError extends Error {
  constructor(readonly field: string) {
    super(`Unloggable door visit field: ${field}`);
  }
}

const INVALID_CHARACTERS = {
  ok: false as const,
  status: 400,
  error: 'Knock and pass fields must not contain control characters or broken Unicode',
  code: 'invalid_characters',
};

/**
 * The first string field of a visit-log row that carries a control character or a lone surrogate (the knock
 * message may carry newlines), or null. Postgres text cannot hold U+0000 and a lone surrogate is not valid UTF-8:
 * such a row must never be attempted. Exported for the test that proves this last guard.
 */
export function loggableRowProblem(row: Record<string, unknown>): string | null {
  for (const [field, value] of Object.entries(row)) {
    if (hasForbiddenText(value, field === 'knockMessage' ? '\n' : '')) return field;
  }
  return null;
}

class DoorGoneError extends Error {
  constructor() {
    super('Door no longer exists');
  }
}

/** C0 controls, DEL and C1 controls, except the characters in `allowed`. */
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/g;
/** A high surrogate not followed by a low one, or a low surrogate not preceded by a high one. */
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** True when a string carries a control character (other than those in `allowed`) or a lone surrogate. */
function hasForbiddenText(value: unknown, allowed = ''): boolean {
  if (typeof value !== 'string') return false;
  if (LONE_SURROGATE_RE.test(value)) return true;
  for (const m of value.match(CONTROL_CHARS_RE) ?? []) {
    if (!allowed.includes(m)) return true;
  }
  return false;
}

function passFieldTooLong(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return [obj.passId, obj.ownerAddress].some((v) => typeof v === 'string' && v.length > MAX_LOGGED_PASS_FIELD);
}

/** The pass fields the server reads (string ones), checked like the knock: none may carry control characters. */
function passHasForbiddenText(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  for (const field of ['doorId', 'visitorAddress', 'ownerAddress', 'passId', 'expiresAt'] as const) {
    if (hasForbiddenText(obj[field])) return true;
  }
  return hasForbiddenText(obj.ownerSignature, '\t\n\r');
}

/**
 * What the log keeps of a pass signature: the canonical base64 when it verified (an `owner_pass` visit), otherwise
 * `sha256:<hex>` of its UTF-8 bytes as sent. Small, and still proves what was sent.
 */
function loggedPassSignature(decided: { authMethod: DoorAuthMethod; passSignature: string | null }): string | null {
  if (decided.passSignature === null) return null;
  if (decided.authMethod === 'owner_pass') return decided.passSignature;
  return 'sha256:' + crypto.createHash('sha256').update(decided.passSignature, 'utf8').digest('hex');
}

function parseOptionalPass(raw: unknown): Validated<SignedDoorPass | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'pass must be a JSON object' };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.ownerSignature === 'string' && obj.ownerSignature.length > MAX_SIGNATURE_LENGTH) {
    return { ok: false, error: 'pass.ownerSignature is too long' };
  }
  return {
    ok: true,
    value: {
      v: obj.v as 1,
      blockHeight: obj.blockHeight as number,
      parcelTxIndex: obj.parcelTxIndex as number,
      doorId: obj.doorId as string,
      visitorAddress: obj.visitorAddress as string,
      ownerAddress: obj.ownerAddress as string,
      passId: obj.passId as string,
      expiresAt: obj.expiresAt as string,
      ownerSignature: obj.ownerSignature as string,
    },
  };
}

async function checkLiveOwnership(address: string, blockHeight: number): Promise<OwnershipAnswer> {
  try {
    const gate = await requireLiveBlockOwner(address, blockHeight);
    if (gate.ok) return 'owner';
    if (gate.status === 503 || gate.code === 'onchain_unavailable') return 'unavailable';
    return 'not_owner';
  } catch {
    return 'unavailable';
  }
}

export interface OpenDoorSuccessData {
  open: true;
  authMethod: Exclude<DoorAuthMethod, 'denied'>;
  insidePayload: string | null;
  receipt: DoorReceipt;
}

export async function openDoor(
  input: { blockHeight: number; doorId: string; body: Record<string, unknown>; nowMs?: number },
  db: DoorDb = defaultDb()
): Promise<ServiceResult<OpenDoorSuccessData>> {
  const { blockHeight, doorId, body } = input;
  const nowMs = input.nowMs ?? Date.now();

  // 0. No attestation key, no visit: refused before the challenge is consumed and before any
  //    ownership lookup, so the visitor's signed knock stays usable once the key is set.
  //    The key read here is the one that signs this visit's row (step 7).
  const attestationKey = getDoorAttestationKey();
  if (!attestationKey) return { ...ATTESTATION_UNAVAILABLE };

  const rawVisitor = body.visitorAddress;
  if (!isValidDoorAddress(rawVisitor)) {
    return { ok: false, status: 400, error: 'Valid Bitcoin visitorAddress is required' };
  }
  const rawKnockMessage = body.knockMessage;
  if (
    typeof rawKnockMessage !== 'string' ||
    rawKnockMessage.length === 0 ||
    rawKnockMessage.length > MAX_MESSAGE_LENGTH
  ) {
    return { ok: false, status: 400, error: 'knockMessage is required' };
  }
  const rawVisitorSignature = body.visitorSignature;
  if (
    typeof rawVisitorSignature !== 'string' ||
    rawVisitorSignature.length === 0 ||
    rawVisitorSignature.length > MAX_SIGNATURE_LENGTH
  ) {
    return { ok: false, status: 400, error: 'visitorSignature is required' };
  }

  const parsedPass = parseOptionalPass(body.pass);
  if (!parsedPass.ok) return { ok: false, status: 400, error: parsedPass.error };

  // Control characters or broken Unicode in a knock or pass field: refused here, before the challenge is
  // consumed. Postgres text cannot store U+0000, so such a row would fail to insert after the nonce was spent and
  // the visit would go unlogged. Signatures may keep the whitespace wallets wrap them with (the verifier strips it
  // and the log stores the canonical form), nothing else.
  if (hasForbiddenText(rawKnockMessage, '\n') || hasForbiddenText(rawVisitorSignature, '\t\n\r') || passHasForbiddenText(body.pass)) {
    return { ...INVALID_CHARACTERS };
  }
  // A refused pass logs its passId and owner address; longer than the log keeps, they would be cut, and a cut can
  // split a surrogate pair. Refused here, before the challenge is consumed, so nothing is ever cut.
  if (passFieldTooLong(body.pass)) {
    return {
      ok: false,
      status: 400,
      error: `pass.passId and pass.ownerAddress must be at most ${MAX_LOGGED_PASS_FIELD} characters`,
      code: 'pass_field_too_long',
    };
  }

  const normalizedVisitor = normalizeAddress(rawVisitor);
  const knockMessage = rawKnockMessage;
  const visitorSignature = rawVisitorSignature;
  const pass = parsedPass.value;

  // 1. Parse canonical knock message & confirm exact route/visitor binding + expiry.
  const parsedKnock = parseKnockMessage(knockMessage);
  if (!parsedKnock) {
    return { ok: false, status: 401, error: 'Malformed knock message', code: 'invalid_knock_message' };
  }
  if (
    parsedKnock.blockHeight !== blockHeight ||
    parsedKnock.doorId !== doorId ||
    !addressesEqual(parsedKnock.visitorAddress, normalizedVisitor)
  ) {
    return {
      ok: false,
      status: 401,
      error: 'Knock message does not match door, block, or visitor',
      code: 'knock_binding_mismatch',
    };
  }
  if (Date.parse(parsedKnock.expiresAt) <= nowMs) {
    return { ok: false, status: 401, error: 'Knock challenge has expired', code: 'challenge_expired' };
  }

  // 2. Load the door (fail closed with 503 on any DB error).
  let foundDoor: ParcelDoorRecord | null;
  try {
    foundDoor = await db.parcelDoor.findUnique({ where: { id: doorId } });
  } catch (err) {
    console.error('[doors] openDoor door lookup failed:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Door service unavailable', code: 'service_unavailable' };
  }
  if (!foundDoor || foundDoor.blockHeight !== blockHeight) {
    return { ok: false, status: 404, error: 'Door not found', code: 'not_found' };
  }
  const door: ParcelDoorRecord = foundDoor;
  if (parsedKnock.parcelTxIndex !== door.parcelTxIndex) {
    return {
      ok: false,
      status: 401,
      error: 'Knock message parcel does not match door',
      code: 'knock_binding_mismatch',
    };
  }

  // 3. Verify visitor BIP-322 signature over exact `knockMessage` before spending the nonce.
  const canonicalVisitorSignature = verifiedBip322Signature(normalizedVisitor, knockMessage, visitorSignature);
  if (canonicalVisitorSignature === null) {
    return { ok: false, status: 401, error: 'Invalid visitor BIP-322 signature', code: 'invalid_signature' };
  }
  /** What the log stores, hashes and returns: the verified signature as standard base64. */
  const loggedVisitorSignature: string = canonicalVisitorSignature;

  // 4. Atomically consume the one-time `Challenge` row (`purpose: 'door.enter'`).
  try {
    const consumed = await db.challenge.updateMany({
      where: {
        challenge: doorChallengeStorageKey(knockMessage),
        address: normalizedVisitor,
        purpose: DOOR_CHALLENGE_PURPOSE,
        consumedAt: null,
        expiresAt: { gt: new Date(nowMs) },
      },
      data: { consumedAt: new Date(nowMs) },
    });
    if (consumed.count !== 1) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid, expired, or already-used challenge nonce',
        code: 'invalid_nonce',
      };
    }
  } catch (err) {
    console.error('[doors] openDoor challenge consume failed:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Challenge service unavailable', code: 'service_unavailable' };
  }

  // 5. Gather live ownership answers lazily (cached per normalized address for this request).
  const ownershipCache = new Map<string, OwnershipAnswer>();
  const getOwnership = async (address: string): Promise<OwnershipAnswer> => {
    const key = normalizeAddress(address);
    const cached = ownershipCache.get(key);
    if (cached !== undefined) return cached;
    const answer = await checkLiveOwnership(key, door.blockHeight);
    ownershipCache.set(key, answer);
    return answer;
  };

  let visitorOwnership: OwnershipAnswer = 'not_owner';
  let policyOwnerOwnership: OwnershipAnswer | undefined;
  let passSignatureValid: boolean | undefined;
  // The pass as the policy sees it: once its owner signature verifies, that signature in its canonical spelling.
  let policyPass = pass;
  let passOwnerOwnership: OwnershipAnswer | undefined;

  if (door.enabled) {
    visitorOwnership = await getOwnership(normalizedVisitor);
    if (visitorOwnership === 'unavailable') {
      return {
        ok: false,
        status: 503,
        error: 'On-chain ownership could not be confirmed right now. Retry shortly.',
        code: 'onchain_unavailable',
      };
    }

    if (visitorOwnership === 'not_owner' && isVisitorOnAllowList(door.allowList, normalizedVisitor)) {
      policyOwnerOwnership = await getOwnership(door.policyOwnerAddress);
      if (policyOwnerOwnership === 'unavailable') {
        return {
          ok: false,
          status: 503,
          error: 'On-chain ownership could not be confirmed right now. Retry shortly.',
          code: 'onchain_unavailable',
        };
      }
    }

    if (visitorOwnership === 'not_owner' && policyOwnerOwnership !== 'owner' && pass) {
      const staticCheck = checkPassStatic(pass, door, normalizedVisitor, nowMs);
      if (staticCheck.ok) {
        const canonicalPassText = buildPassMessage({
          v: 1,
          blockHeight: pass.blockHeight,
          parcelTxIndex: pass.parcelTxIndex,
          doorId: pass.doorId,
          visitorAddress: pass.visitorAddress,
          ownerAddress: pass.ownerAddress,
          passId: pass.passId,
          expiresAt: pass.expiresAt,
        });
        const canonicalPassSignature = verifiedBip322Signature(
          staticCheck.normalizedOwnerAddress,
          canonicalPassText,
          pass.ownerSignature
        );
        passSignatureValid = canonicalPassSignature !== null;
        if (canonicalPassSignature !== null) policyPass = { ...pass, ownerSignature: canonicalPassSignature };
        if (passSignatureValid) {
          passOwnerOwnership = await getOwnership(staticCheck.normalizedOwnerAddress);
          if (passOwnerOwnership === 'unavailable') {
            return {
              ok: false,
              status: 503,
              error: 'On-chain ownership could not be confirmed right now. Retry shortly.',
              code: 'onchain_unavailable',
            };
          }
        }
      }
    }
  }

  // 6. Run pure policy engine.
  const outcome = evaluateDoorPolicy({
    door,
    visitorAddress: normalizedVisitor,
    pass: policyPass,
    nowMs,
    visitorOwnership,
    policyOwnerOwnership,
    passSignatureValid,
    passOwnerOwnership,
  });

  if (outcome.status === 'unavailable') {
    return {
      ok: false,
      status: 503,
      error: outcome.reason,
      code: 'onchain_unavailable',
    };
  }
  const decided = outcome;
  // Verified pass signature: canonical base64; unverified: its sha256 digest (never the raw string).
  const passSignatureForLog = loggedPassSignature(decided);

  // 7. Single Prisma transaction: lock the ParcelDoor row (`FOR UPDATE`), read
  //    the last `seq`/`entryHash`, append the `DoorVisitLog` row, and commit
  //    BEFORE ever returning `open: true`.
  let receipt: DoorReceipt;
  try {
    receipt = await db.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "ParcelDoor" WHERE "id" = ${door.id} FOR UPDATE`;
        if (!Array.isArray(locked) || locked.length === 0) {
          throw new DoorGoneError();
        }

        const last = await tx.doorVisitLog.findFirst({
          where: { doorId: door.id },
          orderBy: { seq: 'desc' },
          select: { seq: true, entryHash: true },
        });

        const seq = last ? last.seq + 1 : 1;
        const prevHash = last ? last.entryHash : DOOR_GENESIS_PREV_HASH;
        const occurredAt = input.nowMs !== undefined ? new Date(input.nowMs) : new Date();
        const occurredAtIso = occurredAt.toISOString();
        const id = createDoorLogId(occurredAt.getTime());

        const hashedFields: DoorVisitLogHashedFields = {
          id,
          doorId: door.id,
          blockHeight: door.blockHeight,
          parcelTxIndex: door.parcelTxIndex,
          seq,
          visitorAddress: normalizedVisitor,
          decision: decided.decision,
          authMethod: decided.authMethod,
          passId: decided.passId,
          passOwnerAddress: decided.passOwnerAddress,
          passSignature: passSignatureForLog,
          knockMessage,
          visitorSignature: loggedVisitorSignature,
          prevHash,
          occurredAt: occurredAtIso,
        };

        const entryHash = computeDoorLogEntryHash(hashedFields);
        // Always signed: step 0 refused the visit when there is no key.
        const serverSig = signDoorAttestation(attestationKey.seed, entryHash);
        const serverKid = attestationKey.kid;

        const rowData = {
          id,
          doorId: door.id,
          blockHeight: door.blockHeight,
          parcelTxIndex: door.parcelTxIndex,
          seq,
          visitorAddress: normalizedVisitor,
          decision: decided.decision,
          authMethod: decided.authMethod,
          passId: decided.passId,
          passOwnerAddress: decided.passOwnerAddress,
          passSignature: passSignatureForLog,
          knockMessage,
          visitorSignature: loggedVisitorSignature,
          prevHash,
          entryHash,
          serverSig,
          serverKid,
          occurredAt,
        };
        // Last guard, meant to be unreachable: text Postgres cannot store is refused instead of inserted.
        const problem = loggableRowProblem(rowData);
        if (problem) throw new UnloggableRowError(problem);

        await tx.doorVisitLog.create({ data: rowData });

        return {
          id,
          doorId: door.id,
          blockHeight: door.blockHeight,
          parcelTxIndex: door.parcelTxIndex,
          seq,
          visitorAddress: normalizedVisitor,
          decision: decided.decision,
          authMethod: decided.authMethod,
          passId: decided.passId,
          visitorSignature: loggedVisitorSignature,
          prevHash,
          entryHash,
          serverSig,
          serverKid,
          occurredAt: occurredAtIso,
        };
      },
      { maxWait: TX_BUDGET_MS, timeout: TX_BUDGET_MS }
    );
  } catch (err) {
    if (err instanceof DoorGoneError) {
      return { ok: false, status: 404, error: 'Door not found', code: 'not_found' };
    }
    if (err instanceof UnloggableRowError) {
      console.error('[doors] openDoor refused an unloggable row field:', err.field);
      return { ...INVALID_CHARACTERS };
    }
    console.error('[doors] openDoor log transaction failed:', err instanceof Error ? err.message : err);
    return {
      ok: false,
      status: 503,
      error: 'Failed to record door visit; door remains closed',
      code: 'service_unavailable',
    };
  }

  // 8. Only reached AFTER the DoorVisitLog transaction committed.
  if (decided.status === 'deny') {
    return {
      ok: false,
      status: 403,
      error: decided.reason,
      code: 'door_denied',
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      open: true,
      authMethod: decided.authMethod,
      insidePayload: door.insidePayload,
      receipt,
    },
  };
}

// ── Owner visit log read + hash-chain check ──────────────────────────────

function toLogEntry(row: DoorVisitLogDbRow): DoorVisitLogEntry {
  return {
    id: row.id,
    doorId: row.doorId,
    blockHeight: row.blockHeight,
    parcelTxIndex: row.parcelTxIndex,
    seq: row.seq,
    visitorAddress: row.visitorAddress,
    decision: row.decision as DoorDecision,
    authMethod: row.authMethod as DoorAuthMethod,
    passId: row.passId,
    passOwnerAddress: row.passOwnerAddress,
    passSignature: row.passSignature,
    knockMessage: row.knockMessage,
    visitorSignature: row.visitorSignature,
    prevHash: row.prevHash,
    entryHash: row.entryHash,
    serverSig: row.serverSig,
    serverKid: row.serverKid,
    occurredAt: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : new Date(row.occurredAt).toISOString(),
  };
}

export interface DoorLogPageData {
  enabled: true;
  doorId: string;
  blockHeight: number;
  /** `asc` (default): oldest first, `after` paging. `desc`: newest first, `before` paging. */
  logs: DoorVisitLogEntry[];
  chainValid: boolean;
  chainHead?: string;
  chainError?: { brokenAt: number; reason: string };
}

export async function getDoorVisitLogs(
  input: {
    blockHeight: number;
    doorId: string;
    after: number | null;
    limit: number;
    /** Newest first with `before` paging; the default stays oldest first with `after`. */
    order?: 'asc' | 'desc';
    before?: number | null;
  },
  db: DoorDb = defaultDb()
): Promise<ServiceResult<DoorLogPageData>> {
  if (input.order === 'desc') return getDoorVisitLogsNewestFirst({ ...input, before: input.before ?? null }, db);
  const { blockHeight, doorId, after, limit } = input;
  try {
    const door = await db.parcelDoor.findUnique({
      where: { id: doorId },
      select: { id: true, blockHeight: true },
    });
    if (!door || door.blockHeight !== blockHeight) {
      return { ok: false, status: 404, error: 'Door not found', code: 'not_found' };
    }

    const rows = await db.doorVisitLog.findMany({
      where: {
        doorId,
        ...(after !== null ? { seq: { gt: after } } : {}),
      },
      orderBy: { seq: 'asc' },
      take: limit,
    });

    const entries = rows.map(toLogEntry);

    let chain: ReturnType<typeof verifyDoorLogChain>;
    if (entries.length === 0) {
      chain = { ok: true, checked: 0, head: DOOR_GENESIS_PREV_HASH };
    } else if (after !== null && after > 0) {
      const predecessor = await db.doorVisitLog.findFirst({
        where: { doorId, seq: after },
        select: { seq: true, entryHash: true },
      });
      if (!predecessor) {
        chain = { ok: false, checked: 0, brokenAt: after, reason: `missing predecessor row at seq ${after}` };
      } else {
        chain = verifyDoorLogChain(entries, { prevHash: predecessor.entryHash, seq: after + 1 });
      }
    } else {
      chain = verifyDoorLogChain(entries);
    }

    return {
      ok: true,
      status: 200,
      data: {
        enabled: true,
        doorId,
        blockHeight,
        logs: entries,
        chainValid: chain.ok,
        ...(chain.ok
          ? { chainHead: chain.head }
          : { chainError: { brokenAt: chain.brokenAt, reason: chain.reason } }),
      },
    };
  } catch (err) {
    console.error('[doors] getDoorVisitLogs failed:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Door visit log unavailable', code: 'service_unavailable' };
  }
}

/**
 * Newest-first page: the `limit` highest `seq` rows below `before` (all rows
 * when `before` is null), returned in descending `seq`. `chainValid` covers the
 * rows on this page: each row's hash, `seq` continuity, and the link of the
 * oldest row to its stored predecessor (or to genesis at `seq` 1). Rows older
 * than that predecessor are not checked here; the ascending mode checks a
 * door's log from genesis.
 */
async function getDoorVisitLogsNewestFirst(
  input: { blockHeight: number; doorId: string; limit: number; before: number | null },
  db: DoorDb
): Promise<ServiceResult<DoorLogPageData>> {
  const { blockHeight, doorId, limit, before } = input;
  try {
    const door = await db.parcelDoor.findUnique({
      where: { id: doorId },
      select: { id: true, blockHeight: true },
    });
    if (!door || door.blockHeight !== blockHeight) {
      return { ok: false, status: 404, error: 'Door not found', code: 'not_found' };
    }

    const rows = await db.doorVisitLog.findMany({
      where: { doorId, ...(before !== null ? { seq: { lt: before } } : {}) },
      orderBy: { seq: 'desc' },
      take: limit,
    });
    const entries = rows.map(toLogEntry);
    const ascending = [...entries].sort((a, b) => a.seq - b.seq);

    let chain: ReturnType<typeof verifyDoorLogChain>;
    if (ascending.length === 0) {
      chain = { ok: true, checked: 0, head: DOOR_GENESIS_PREV_HASH };
    } else if (ascending[0].seq === 1) {
      chain = verifyDoorLogChain(ascending);
    } else {
      const lowest = ascending[0].seq;
      const predecessor = await db.doorVisitLog.findFirst({
        where: { doorId, seq: lowest - 1 },
        select: { seq: true, entryHash: true },
      });
      chain = predecessor
        ? verifyDoorLogChain(ascending, { prevHash: predecessor.entryHash, seq: lowest })
        : { ok: false, checked: 0, brokenAt: lowest - 1, reason: `missing predecessor row at seq ${lowest - 1}` };
    }

    return {
      ok: true,
      status: 200,
      data: {
        enabled: true,
        doorId,
        blockHeight,
        logs: [...ascending].reverse(),
        chainValid: chain.ok,
        ...(chain.ok
          ? { chainHead: chain.head }
          : { chainError: { brokenAt: chain.brokenAt, reason: chain.reason } }),
      },
    };
  } catch (err) {
    console.error('[doors] getDoorVisitLogs (newest first) failed:', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Door visit log unavailable', code: 'service_unavailable' };
  }
}
