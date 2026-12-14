/**
 * https://blockgenomics.io/.well-known/door-keys.json
 *
 * The public half of the key that server-signs every door visitor-log row:
 * `serverSig` is an Ed25519 signature (base64) over the row's `entryHash` string
 * (UTF-8), made with `BG_DOOR_ATTESTATION_KEY`; `serverKid` names the key here.
 * Derived at request time; only key ids and 32-byte public keys (base64) are
 * ever served, never a seed.
 *
 * `retired` lists earlier keys from `BG_DOOR_RETIRED_KEYS` (lib/doors/door-keys.ts),
 * so rows signed before a rotation stay checkable.
 *
 * Same key format and key id as the event keys file
 * (/.well-known/bg-event-keys.json, lib/block-event-core `parseSystemKey` /
 * `keyId`), but a separate file and a separate secret.
 *
 * Cache: 60 s public while a key is configured; `no-store` while none is, so the
 * key shows at once when it is first set.
 */

import { doorAttestationPublicKey } from '@/lib/doors/server';
import { buildDoorKeysFile, parseRetiredDoorKeys } from '@/lib/doors/door-keys';

export const dynamic = 'force-dynamic';

export function GET() {
  const active = doorAttestationPublicKey();
  const body = buildDoorKeysFile(active, parseRetiredDoorKeys(process.env.BG_DOOR_RETIRED_KEYS));
  return Response.json(body, {
    headers: {
      'Cache-Control': active ? 'public, max-age=60, s-maxage=60' : 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
