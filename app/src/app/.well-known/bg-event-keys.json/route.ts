/**
 * https://blockgenomics.io/.well-known/bg-event-keys.json
 *
 * The public half of the system key that signs `bg-event/1` system events and
 * attests every event hash (Living Block, spec §5.2). Derived at request time
 * from `BG_EVENT_SIGNING_KEY`; only the public key and its id are ever served.
 * With no key configured the list is empty and events read `signer.scheme:
 * "unsigned"`. A verifier fetches this once and pins it.
 *
 * Retired keys (`lib/bg-event-retired-keys.ts`) stay listed with their
 * `retiredAt`, so a rotation never makes an earlier attestation unverifiable;
 * a verifier accepts a retired key only for events dated before `retiredAt`.
 *
 * Edge-cached for 5 minutes (+60 s stale-while-revalidate), not an hour: the
 * first fetch after `BG_EVENT_SIGNING_KEY` is set must not keep serving the
 * empty list for long. Still, set the key BEFORE anything fetches this file
 * (docs/RUNBOOK-CICD.md, "Turning on the Living Block event spine").
 *
 * Post-quantum: with `BG_EVENT_PQ_SIGNING_KEY` set, the ML-DSA-65 public key
 * (`alg: "ML-DSA-65"`, `bg-pq-` id) follows the Ed25519 ones, retired
 * ML-DSA-65 keys stay listed, and `BG_EVENT_PQ_REQUIRED_FROM` is published as
 * `pqRequiredFrom`. With neither variable set (and no retired ML-DSA-65 key)
 * the file is exactly what it was before.
 */

import { publishedKeys } from '@/lib/block-event-core';
import { RETIRED_SYSTEM_KEYS } from '@/lib/bg-event-retired-keys';
import { pqPublishOptions, systemKey } from '@/lib/block-events';

export const dynamic = 'force-dynamic';

export function GET() {
  const pq = pqPublishOptions();
  return Response.json(pq ? publishedKeys(systemKey(), RETIRED_SYSTEM_KEYS, pq) : publishedKeys(systemKey()), {
    headers: {
      'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=60',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
