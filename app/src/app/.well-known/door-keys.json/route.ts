/**
 * https://blockgenomics.io/.well-known/door-keys.json
 *
 * The public half of the key that server-signs every door visitor-log row:
 * `serverSig` is an Ed25519 signature (base64) over the row's `entryHash` string
 * (UTF-8), made with `BG_DOOR_ATTESTATION_KEY`; `serverKid` names the key here.
 * Derived at request time; only the key id and the 32-byte public key (base64)
 * are ever served, never the seed. No key configured: empty lists, 200.
 *
 * Same key format and key id as the event keys file
 * (/.well-known/bg-event-keys.json, lib/block-event-core `parseSystemKey` /
 * `keyId`), but a separate file and a separate secret: door rows and events are
 * signed by different keys. `retired` stays empty until key rotation exists.
 *
 * Short public cache (60 s): a newly set key shows within a minute.
 */

import { doorAttestationPublicKey } from '@/lib/doors/server';

export const dynamic = 'force-dynamic';

interface DoorKeysFile {
  keys: Array<{ kid: string; alg: 'ed25519'; publicKey: string; status: 'active' }>;
  retired: Array<{ kid: string; alg: 'ed25519'; publicKey: string; status: 'retired'; retiredAt: string }>;
}

export function GET() {
  const key = doorAttestationPublicKey();
  const body: DoorKeysFile = {
    keys: key ? [{ kid: key.kid, alg: 'ed25519', publicKey: Buffer.from(key.publicKey).toString('base64'), status: 'active' }] : [],
    retired: [],
  };
  return Response.json(body, {
    headers: {
      'Cache-Control': 'public, max-age=60, s-maxage=60',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
