/**
 * `bg-door/1` — pure types, constants, and public projection helpers for
 * server-locked parcel doors and the append-only visitor log.
 *
 * No Prisma, no env, no Node-only imports.
 */

export const DOOR_FORMAT = 'bg-door/1' as const;
export const DOOR_CHALLENGE_PURPOSE = 'door.enter' as const;
export const DOOR_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export const DOOR_KNOCK_HEADER = 'Block Genomics Door Knock v1' as const;
export const DOOR_PASS_HEADER = 'Block Genomics Door Pass v1' as const;

/** `prevHash` of the first visit log entry (`seq === 1`) for a door. */
export const DOOR_GENESIS_PREV_HASH = 'sha256:' + '0'.repeat(64);

export const MAX_DOORS_PER_BLOCK = 64;
export const MAX_ALLOW_LIST_SIZE = 500;
export const MAX_REVOKED_PASS_IDS = 1000;
export const MAX_LABEL_LENGTH = 80;
export const MAX_INSIDE_PAYLOAD_BYTES = 8192;
export const MAX_SIGNATURE_LENGTH = 4096;
export const MAX_MESSAGE_LENGTH = 4096;
export const MAX_ID_LENGTH = 128;
export const DOOR_LOG_PAGE_MAX = 200;

export const DEFAULT_DOOR_WIDTH_M = 1.2;
export const DEFAULT_DOOR_HEIGHT_M = 2.2;

export type DoorDecision = 'allow' | 'deny';
export type DoorAuthMethod = 'owner' | 'allowlist' | 'owner_pass' | 'denied';

export interface DoorGeometry {
  posX: number;
  posY: number;
  posZ: number;
  rotY: number;
  widthM: number;
  heightM: number;
}

/**
 * Public door view returned by `GET /api/v1/blocks/[height]/doors`.
 * Deliberately excludes `allowList`, `revokedPassIds`, `insidePayload`,
 * and `policyOwnerAddress`.
 */
export interface PublicDoor {
  id: string;
  blockHeight: number;
  parcelTxIndex: number;
  label: string;
  geometry: DoorGeometry;
  enabled: boolean;
  locked: boolean;
}

/** Full door view returned only to the verified live block owner on create/patch. */
export interface OwnerDoor extends PublicDoor {
  policyOwnerAddress: string;
  allowList: string[];
  revokedPassIds: string[];
  insidePayload: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Shape of a `ParcelDoor` row from Postgres / Prisma. */
export interface ParcelDoorRecord {
  id: string;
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
  createdAt: Date;
  updatedAt: Date;
}

/** Public subset selected from `ParcelDoor` so secrets never leave Postgres on GET. */
export interface ParcelDoorPublicRow {
  id: string;
  blockHeight: number;
  parcelTxIndex: number;
  label: string;
  posX: number;
  posY: number;
  posZ: number;
  rotY: number;
  widthM: number;
  heightM: number;
  enabled: boolean;
}

/** Fields bound into the canonical knock text signed by a visitor via BIP-322. */
export interface DoorKnockFields {
  blockHeight: number;
  parcelTxIndex: number;
  doorId: string;
  visitorAddress: string;
  nonce: string;
  issuedAt: string; // ISO-8601 UTC
  expiresAt: string; // ISO-8601 UTC
}

/** Fields bound into the canonical guest pass text signed by the block owner via BIP-322. */
export interface DoorPassFields {
  v: 1;
  blockHeight: number;
  parcelTxIndex: number;
  doorId: string;
  visitorAddress: string;
  ownerAddress: string;
  passId: string;
  expiresAt: string; // ISO-8601 UTC
}

export interface SignedDoorPass extends DoorPassFields {
  ownerSignature: string;
}

/** Closed field set hashed into `DoorVisitLog.entryHash`. */
export interface DoorVisitLogHashedFields {
  id: string;
  doorId: string;
  blockHeight: number;
  parcelTxIndex: number;
  seq: number;
  visitorAddress: string;
  decision: DoorDecision;
  authMethod: DoorAuthMethod;
  passId: string | null;
  passOwnerAddress: string | null;
  passSignature: string | null;
  knockMessage: string;
  visitorSignature: string;
  prevHash: string;
  occurredAt: string; // ISO-8601 UTC
}

export interface DoorVisitLogEntry extends DoorVisitLogHashedFields {
  entryHash: string;
  serverSig: string | null;
  serverKid: string | null;
}

export interface DoorVisitLogDbRow {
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
}

export interface DoorReceipt {
  id: string;
  doorId: string;
  blockHeight: number;
  parcelTxIndex: number;
  seq: number;
  visitorAddress: string;
  decision: DoorDecision;
  authMethod: DoorAuthMethod;
  passId: string | null;
  /** The visitor's signature exactly as logged and hashed: the one that verified, as standard base64. */
  visitorSignature: string;
  prevHash: string;
  entryHash: string;
  serverSig: string | null;
  serverKid: string | null;
  occurredAt: string;
}

export interface DoorChallengeData {
  nonce: string;
  knockMessage: string;
  purpose: typeof DOOR_CHALLENGE_PURPOSE;
  doorId: string;
  blockHeight: number;
  parcelTxIndex: number;
  visitorAddress: string;
  issuedAt: string;
  expiresAt: string;
}

/** Closed public projection: never forwards private policy or payload fields. */
export function toPublicDoor(row: ParcelDoorPublicRow): PublicDoor {
  return {
    id: row.id,
    blockHeight: row.blockHeight,
    parcelTxIndex: row.parcelTxIndex,
    label: row.label,
    geometry: {
      posX: row.posX,
      posY: row.posY,
      posZ: row.posZ,
      rotY: row.rotY,
      widthM: row.widthM,
      heightM: row.heightM,
    },
    enabled: row.enabled,
    locked: true,
  };
}

/** Owner projection returned on authenticated create and patch calls. */
export function toOwnerDoor(row: ParcelDoorRecord): OwnerDoor {
  return {
    ...toPublicDoor(row),
    policyOwnerAddress: row.policyOwnerAddress,
    allowList: [...row.allowList],
    revokedPassIds: [...row.revokedPassIds],
    insidePayload: row.insidePayload,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : new Date(row.createdAt).toISOString(),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : new Date(row.updatedAt).toISOString(),
  };
}
