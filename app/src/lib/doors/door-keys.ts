/**
 * The door keys file (`/.well-known/door-keys.json`): the active door attestation
 * key and the retired ones, public halves only.
 *
 * Retired keys come from `BG_DOOR_RETIRED_KEYS`, a JSON array of
 * `{ "kid": "bg-sys-…", "publicKey": "<base64, 32 bytes>", "retiredAt": "<ISO-8601 UTC>" }`,
 * the same entry shape as the event keys' `RETIRED_SYSTEM_KEYS`
 * (lib/bg-event-retired-keys.ts, a list in code there). Rotation: set the new
 * seed in `BG_DOOR_ATTESTATION_KEY` and, in the same deploy, append the old key's
 * kid and publicKey (as this file served them) with retiredAt = when the new key
 * went live, so rows signed under the old key stay checkable.
 *
 * Each entry is checked: a 32-byte public key whose `keyId` equals its kid, and a
 * real calendar instant. A bad entry is skipped (one warning naming its index,
 * never a value); nothing here can make the route fail. The published public
 * key is the canonical base64 of the decoded bytes, not the env text. The first
 * entry for a kid wins; an entry whose public key is the active key's is left
 * out. Never put a seed here: as a "public key" it does not match its kid and is
 * dropped. The env value is parsed once per distinct value (so a bad value warns
 * once, not on every request).
 */

import { fromBase64, keyId } from '@/lib/block-event-core';
import type { RetiredSystemKey } from '@/lib/bg-event-retired-keys';

export interface DoorKeysFile {
  keys: Array<{ kid: string; alg: 'ed25519'; publicKey: string; status: 'active' }>;
  retired: Array<{ kid: string; alg: 'ed25519'; publicKey: string; status: 'retired'; retiredAt: string }>;
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{3})?Z$/;

/** A UTC timestamp whose calendar fields survive a round trip through Date (`2026-02-31` does not). */
function isRealInstant(s: string): boolean {
  const m = ISO_RE.exec(s);
  if (!m) return false;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return false;
  const [, y, mo, da, h, mi, se] = m.map(Number);
  return (
    d.getUTCFullYear() === y &&
    d.getUTCMonth() + 1 === mo &&
    d.getUTCDate() === da &&
    d.getUTCHours() === h &&
    d.getUTCMinutes() === mi &&
    d.getUTCSeconds() === se
  );
}

/** One entry, checked; null when anything about it is wrong (including a throw while decoding). */
function parseEntry(entry: unknown): RetiredSystemKey | null {
  try {
    const e = entry as Partial<RetiredSystemKey> | null;
    if (!e || typeof e !== 'object' || typeof e.kid !== 'string' || typeof e.publicKey !== 'string' || typeof e.retiredAt !== 'string') {
      return null;
    }
    if (!isRealInstant(e.retiredAt)) return null;
    const pub = fromBase64(e.publicKey);
    if (!pub || pub.length !== 32 || keyId(pub) !== e.kid) return null;
    return { kid: e.kid, publicKey: Buffer.from(pub).toString('base64'), retiredAt: e.retiredAt };
  } catch {
    return null;
  }
}

let cachedRaw: string | undefined | null;
let cachedList: RetiredSystemKey[] = [];
let cacheFilled = false;

function parseUncached(raw: string | undefined | null): RetiredSystemKey[] {
  if (!raw || !raw.trim()) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    console.warn('[doors] BG_DOOR_RETIRED_KEYS is not JSON; no retired door keys published');
    return [];
  }
  if (!Array.isArray(list)) {
    console.warn('[doors] BG_DOOR_RETIRED_KEYS is not a JSON array; no retired door keys published');
    return [];
  }
  const out: RetiredSystemKey[] = [];
  list.forEach((entry, i) => {
    const parsed = parseEntry(entry);
    if (!parsed) {
      console.warn(`[doors] BG_DOOR_RETIRED_KEYS entry ${i} is not a valid retired public key; left out`);
    } else if (out.some((r) => r.kid === parsed.kid)) {
      console.warn(`[doors] BG_DOOR_RETIRED_KEYS entry ${i} repeats an earlier kid; left out`);
    } else {
      out.push(parsed);
    }
  });
  return out;
}

/** Parsed once per distinct env value. */
export function parseRetiredDoorKeys(raw: string | undefined | null): RetiredSystemKey[] {
  if (!cacheFilled || raw !== cachedRaw) {
    cachedList = [];
    cachedRaw = raw;
    cachedList = parseUncached(raw);
    cacheFilled = true;
  }
  return cachedList;
}

export function buildDoorKeysFile(
  active: { kid: string; publicKey: Uint8Array } | null,
  retired: readonly RetiredSystemKey[],
): DoorKeysFile {
  const activePub = active ? Buffer.from(active.publicKey).toString('base64') : null;
  return {
    keys: active && activePub ? [{ kid: active.kid, alg: 'ed25519', publicKey: activePub, status: 'active' }] : [],
    retired: retired
      .filter((r) => !active || (r.kid !== active.kid && r.publicKey !== activePub))
      .map((r) => ({ kid: r.kid, alg: 'ed25519' as const, publicKey: r.publicKey, status: 'retired' as const, retiredAt: r.retiredAt })),
  };
}
