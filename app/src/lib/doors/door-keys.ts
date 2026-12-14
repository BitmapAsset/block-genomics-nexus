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
 * Each entry is checked: a 32-byte public key whose `keyId` equals its kid, and
 * a valid timestamp. A bad entry is left out (and named by index in one warning,
 * never by value). Never put a seed here; a seed would not match its kid as a
 * public key and is dropped.
 */

import { fromBase64, keyId } from '@/lib/block-event-core';
import type { RetiredSystemKey } from '@/lib/bg-event-retired-keys';

export interface DoorKeysFile {
  keys: Array<{ kid: string; alg: 'ed25519'; publicKey: string; status: 'active' }>;
  retired: Array<{ kid: string; alg: 'ed25519'; publicKey: string; status: 'retired'; retiredAt: string }>;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

export function parseRetiredDoorKeys(raw: string | undefined | null): RetiredSystemKey[] {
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
    const e = entry as Partial<RetiredSystemKey> | null;
    const pub = typeof e?.publicKey === 'string' ? fromBase64(e.publicKey) : null;
    const ok =
      !!e &&
      typeof e.kid === 'string' &&
      typeof e.retiredAt === 'string' &&
      ISO_RE.test(e.retiredAt) &&
      !Number.isNaN(Date.parse(e.retiredAt)) &&
      !!pub &&
      pub.length === 32 &&
      keyId(pub) === e.kid;
    if (ok) out.push({ kid: e!.kid!, publicKey: e!.publicKey!, retiredAt: e!.retiredAt! });
    else console.warn(`[doors] BG_DOOR_RETIRED_KEYS entry ${i} is not a valid retired public key; left out`);
  });
  return out;
}

export function buildDoorKeysFile(
  active: { kid: string; publicKey: Uint8Array } | null,
  retired: readonly RetiredSystemKey[],
): DoorKeysFile {
  return {
    keys: active ? [{ kid: active.kid, alg: 'ed25519', publicKey: Buffer.from(active.publicKey).toString('base64'), status: 'active' }] : [],
    retired: retired
      .filter((r) => !active || r.kid !== active.kid)
      .map((r) => ({ kid: r.kid, alg: 'ed25519' as const, publicKey: r.publicKey, status: 'retired' as const, retiredAt: r.retiredAt })),
  };
}
