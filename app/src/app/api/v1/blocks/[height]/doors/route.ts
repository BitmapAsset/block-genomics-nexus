/**
 * GET  /api/v1/blocks/[height]/doors — public list of parcel doors on a block
 *      (geometry, label, enabled, and locked only; never allowList, revokedPassIds,
 *      insidePayload, or policyOwnerAddress).
 * POST /api/v1/blocks/[height]/doors — create a parcel door (verified live block owner only).
 */

import { type NextRequest } from 'next/server';
import { enforceRateLimit, WORLD_WRITE_LIMIT } from '@/lib/api-rate-limit';
import { INVALID_BLOCK_HEIGHT_MESSAGE, parseBlockHeight } from '@/lib/block-height';
import { gateDenialResponse, requireVerifiedBlock } from '@/lib/ownership-gate';
import {
  createParcelDoor,
  doorError,
  doorsDisabledWriteResponse,
  doorSuccess,
  isDoorEnabled,
  listPublicDoors,
  NO_STORE_HEADERS,
  parseJsonObject,
  PUBLIC_DOORS_CACHE,
} from '@/lib/doors/server';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ height: string }> }
) {
  const rl = await enforceRateLimit(req, { bucket: 'v1-blocks-doors-read' });
  if (rl.response) return rl.response;

  const { height: rawHeight } = await params;
  const blockHeight = parseBlockHeight(rawHeight);
  if (blockHeight === null) {
    return doorError(INVALID_BLOCK_HEIGHT_MESSAGE, 400, { headers: rl.headers });
  }

  if (!isDoorEnabled()) {
    return doorSuccess({ enabled: false, doors: [] }, 200, { ...rl.headers, ...NO_STORE_HEADERS });
  }

  const res = await listPublicDoors(blockHeight);
  if (!res.ok) {
    return doorError(res.error, res.status, { code: res.code, headers: rl.headers });
  }

  return doorSuccess(res.data, res.status, { ...rl.headers, 'Cache-Control': PUBLIC_DOORS_CACHE });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ height: string }> }
) {
  const rl = await enforceRateLimit(req, { bucket: 'v1-blocks-doors-write', limit: WORLD_WRITE_LIMIT });
  if (rl.response) return rl.response;

  const { height: rawHeight } = await params;
  const blockHeight = parseBlockHeight(rawHeight);
  if (blockHeight === null) {
    return doorError(INVALID_BLOCK_HEIGHT_MESSAGE, 400, { headers: rl.headers });
  }

  if (!isDoorEnabled()) {
    return doorsDisabledWriteResponse(rl.headers);
  }

  const gate = await requireVerifiedBlock(req, blockHeight);
  if (!gate.ok || !gate.walletAddress) {
    return gateDenialResponse(gate);
  }

  const body = await parseJsonObject(req);
  if (!body) {
    return doorError('Request body must be a JSON object', 400, { headers: rl.headers });
  }

  const res = await createParcelDoor({
    blockHeight,
    ownerAddress: gate.walletAddress,
    body,
  });
  if (!res.ok) {
    return doorError(res.error, res.status, { code: res.code, headers: rl.headers });
  }

  return doorSuccess(res.data, res.status, { ...rl.headers, ...NO_STORE_HEADERS });
}
