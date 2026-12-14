/**
 * Pure access-policy engine for `bg-door/1`.
 *
 * Decides `owner | allowlist | owner_pass | denied` (or `unavailable` when a
 * required live ownership check could not reach indexers) solely from injected
 * ownership answers and pass-signature verification results. Zero I/O, zero
 * Prisma — directly unit-testable across every branch.
 *
 * Evaluation order (all fail-closed):
 *   1. Disabled door -> denied.
 *   2. Owner: visitor owns the block live -> allow (`owner`).
 *   3. Allow list: visitor is on `door.allowList` AND `door.policyOwnerAddress`
 *      still owns the block live -> allow (`allowlist`).
 *   4. Owner-signed pass: fields match door/block/parcel/visitor, unexpired,
 *      `passId` not in `revokedPassIds`, owner BIP-322 signature verified, AND
 *      `pass.ownerAddress` owns the block live -> allow (`owner_pass`).
 *   5. Otherwise -> denied (`denied`).
 */

import { addressesEqual, isValidDoorAddress, isValidIsoTimestamp, normalizeAddress } from './crypto';
import type { DoorAuthMethod, DoorDecision, SignedDoorPass } from './types';

export type OwnershipAnswer = 'owner' | 'not_owner' | 'unavailable';

export interface DoorPolicyDoor {
  id: string;
  blockHeight: number;
  parcelTxIndex: number;
  policyOwnerAddress: string;
  allowList: readonly string[];
  revokedPassIds: readonly string[];
  enabled: boolean;
}

export interface DoorPolicyInput {
  door: DoorPolicyDoor;
  visitorAddress: string;
  pass?: SignedDoorPass | null;
  nowMs: number;
  /** Live ownership answer for `visitorAddress` on `door.blockHeight`. */
  visitorOwnership: OwnershipAnswer;
  /** Live ownership answer for `door.policyOwnerAddress` (used when visitor is on `allowList`). */
  policyOwnerOwnership?: OwnershipAnswer;
  /** Result of BIP-322 verification of `pass.ownerSignature` over `buildPassMessage(pass)`. */
  passSignatureValid?: boolean;
  /** Live ownership answer for `pass.ownerAddress` (used when pass static checks & sig succeed). */
  passOwnerOwnership?: OwnershipAnswer;
}

export type DoorPolicyOutcome =
  | {
      status: 'allow';
      decision: Extract<DoorDecision, 'allow'>;
      authMethod: Exclude<DoorAuthMethod, 'denied'>;
      passId: string | null;
      passOwnerAddress: string | null;
      passSignature: string | null;
    }
  | {
      status: 'deny';
      decision: Extract<DoorDecision, 'deny'>;
      authMethod: Extract<DoorAuthMethod, 'denied'>;
      reason: string;
      passId: string | null;
      passOwnerAddress: string | null;
      passSignature: string | null;
    }
  | {
      status: 'unavailable';
      reason: string;
    };

export type PassStaticCheckResult =
  | { ok: true; normalizedOwnerAddress: string; passId: string }
  | { ok: false; reason: string };

const PASS_ID_RE = /^[^\s\u0000-\u001f\u007f]{1,128}$/;

/** Check whether `visitorAddress` appears in `allowList` under canonical normalization. */
export function isVisitorOnAllowList(allowList: readonly string[], visitorAddress: string): boolean {
  const normalizedVisitor = normalizeAddress(visitorAddress);
  return allowList.some((entry) => typeof entry === 'string' && normalizeAddress(entry) === normalizedVisitor);
}

/**
 * Pure local pass validation (binding, revocation, expiry) that requires no
 * signature verification or network call.
 */
export function checkPassStatic(
  pass: SignedDoorPass,
  door: DoorPolicyDoor,
  visitorAddress: string,
  nowMs: number
): PassStaticCheckResult {
  if (pass.v !== 1) {
    return { ok: false, reason: 'Unsupported guest pass version' };
  }
  if (pass.blockHeight !== door.blockHeight) {
    return { ok: false, reason: 'Guest pass block does not match door' };
  }
  if (pass.parcelTxIndex !== door.parcelTxIndex) {
    return { ok: false, reason: 'Guest pass parcel does not match door' };
  }
  if (pass.doorId !== door.id) {
    return { ok: false, reason: 'Guest pass does not match this door' };
  }
  if (!isValidDoorAddress(pass.visitorAddress) || !addressesEqual(pass.visitorAddress, visitorAddress)) {
    return { ok: false, reason: 'Guest pass visitor does not match knocking wallet' };
  }
  if (!isValidDoorAddress(pass.ownerAddress)) {
    return { ok: false, reason: 'Guest pass owner address is invalid' };
  }
  if (typeof pass.passId !== 'string' || !PASS_ID_RE.test(pass.passId)) {
    return { ok: false, reason: 'Guest pass id is invalid' };
  }
  if (typeof pass.ownerSignature !== 'string' || pass.ownerSignature.trim().length === 0) {
    return { ok: false, reason: 'Guest pass signature is missing' };
  }
  if (door.revokedPassIds.includes(pass.passId)) {
    return { ok: false, reason: 'Guest pass has been revoked' };
  }
  if (typeof pass.expiresAt !== 'string' || !isValidIsoTimestamp(pass.expiresAt)) {
    return { ok: false, reason: 'Guest pass expiry timestamp is invalid' };
  }
  const expiresAtMs = Date.parse(pass.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return { ok: false, reason: 'Guest pass has expired' };
  }

  return {
    ok: true,
    normalizedOwnerAddress: normalizeAddress(pass.ownerAddress),
    passId: pass.passId,
  };
}

/** The longest `passId` / pass owner address the log keeps (UTF-16 units); the door refuses longer ones before logging. */
export const MAX_LOGGED_PASS_FIELD = 128;

/**
 * Cut a string to at most `maxUnits` UTF-16 units without splitting a surrogate pair (a cut pair would leave a lone
 * surrogate, which Postgres cannot store as UTF-8 text). Defensive: the door refuses over-long fields first.
 */
export function cutCodePoints(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  let out = '';
  for (const ch of value) {
    if (out.length + ch.length > maxUnits) break;
    out += ch;
  }
  return out;
}

function passAuditFields(pass: SignedDoorPass | null | undefined): {
  passId: string | null;
  passOwnerAddress: string | null;
  passSignature: string | null;
} {
  if (!pass) {
    return { passId: null, passOwnerAddress: null, passSignature: null };
  }
  return {
    passId:
      typeof pass.passId === 'string' && pass.passId.length > 0 ? cutCodePoints(pass.passId, MAX_LOGGED_PASS_FIELD) : null,
    passOwnerAddress:
      typeof pass.ownerAddress === 'string' && pass.ownerAddress.trim().length > 0
        ? cutCodePoints(normalizeAddress(pass.ownerAddress), MAX_LOGGED_PASS_FIELD)
        : null,
    passSignature:
      typeof pass.ownerSignature === 'string' && pass.ownerSignature.length > 0
        ? cutCodePoints(pass.ownerSignature, 4096)
        : null,
  };
}

/**
 * Evaluate door entry policy fail-closed from injected live ownership answers.
 */
export function evaluateDoorPolicy(input: DoorPolicyInput): DoorPolicyOutcome {
  const { door, visitorAddress, pass, nowMs, visitorOwnership } = input;
  const auditPass = passAuditFields(pass);

  if (!door.enabled) {
    return {
      status: 'deny',
      decision: 'deny',
      authMethod: 'denied',
      reason: 'Door is disabled',
      ...auditPass,
    };
  }

  // 1. Live block owner always gets in immediately (even after a transfer).
  if (visitorOwnership === 'owner') {
    return {
      status: 'allow',
      decision: 'allow',
      authMethod: 'owner',
      passId: null,
      passOwnerAddress: null,
      passSignature: null,
    };
  }
  if (visitorOwnership === 'unavailable') {
    return {
      status: 'unavailable',
      reason: 'On-chain ownership could not be confirmed right now. Retry shortly.',
    };
  }

  // 2. Allow list — valid only while `door.policyOwnerAddress` still owns the block live.
  const onAllowList = isVisitorOnAllowList(door.allowList, visitorAddress);
  let allowListStale = false;
  if (onAllowList) {
    if (input.policyOwnerOwnership === 'owner') {
      return {
        status: 'allow',
        decision: 'allow',
        authMethod: 'allowlist',
        passId: null,
        passOwnerAddress: null,
        passSignature: null,
      };
    }
    if (input.policyOwnerOwnership === 'unavailable') {
      return {
        status: 'unavailable',
        reason: 'On-chain ownership could not be confirmed right now. Retry shortly.',
      };
    }
    allowListStale = true;
  }

  // 3. Owner-signed guest pass — checked in full, including live ownership of `pass.ownerAddress`.
  if (pass) {
    const staticCheck = checkPassStatic(pass, door, visitorAddress, nowMs);
    if (!staticCheck.ok) {
      return {
        status: 'deny',
        decision: 'deny',
        authMethod: 'denied',
        reason: staticCheck.reason,
        ...auditPass,
      };
    }
    if (input.passSignatureValid !== true) {
      return {
        status: 'deny',
        decision: 'deny',
        authMethod: 'denied',
        reason: 'Guest pass owner signature is invalid',
        ...auditPass,
      };
    }
    if (input.passOwnerOwnership === 'unavailable') {
      return {
        status: 'unavailable',
        reason: 'On-chain ownership could not be confirmed right now. Retry shortly.',
      };
    }
    if (input.passOwnerOwnership === 'owner') {
      return {
        status: 'allow',
        decision: 'allow',
        authMethod: 'owner_pass',
        passId: staticCheck.passId,
        passOwnerAddress: staticCheck.normalizedOwnerAddress,
        passSignature: pass.ownerSignature,
      };
    }
    return {
      status: 'deny',
      decision: 'deny',
      authMethod: 'denied',
      reason: 'Guest pass issuer no longer owns this block',
      ...auditPass,
    };
  }

  // 4. Denied.
  return {
    status: 'deny',
    decision: 'deny',
    authMethod: 'denied',
    reason: allowListStale
      ? 'Door allow list is no longer active because the block owner changed'
      : 'Visitor is not authorized for this door',
    passId: null,
    passOwnerAddress: null,
    passSignature: null,
  };
}
