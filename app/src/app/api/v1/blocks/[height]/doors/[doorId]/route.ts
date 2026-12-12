/**
 * PATCH /api/v1/blocks/[height]/doors/[doorId]
 *
 * Update a parcel door's policy, label, payload, or geometry.
 * Strictly owner-only via `requireVerifiedBlock`.
 */

import { type NextRequest } from 'next/server';
import { enforceRateLimit, WORLD_WRITE_LIMIT } from '@/lib/api-rate-limit';
import { INVALID_BLOCK_HEIGHT_MESSAGE, parseBlockHeight } from '@/lib/block-height';
import { gateDenialResponse, requireVerifiedBlock } from '@/lib/ownership-gate';
import {
  doorError,
  doorsDisabledWriteResponse,
  doorSuccess,
  isDoorEnabled,
  isValidDoorId,
  NO_STORE_HEADERS,
  parseJsonObject,
  updateParcelDoor,
} from '@/lib/doors/server';

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ height: string; doorId: string }> }
) {
  const rl = await enforceRateLimit(req, { bucket: 'v1-blocks-doors-write', limit: WORLD_WRITE_LIMIT });
  if (rl.response) return rl.response;

  const { height: rawHeight, doorId } = await params;
  const blockHeight = parseBlockHeight(rawHeight);
  if (blockHeight === null) {
    return doorError(INVALID_BLOCK_HEIGHT_MESSAGE, 400, { headers: rl.headers });
  }
  if (!isValidDoorId(doorId)) {
    return doorError('Invalid doorId', 400, { headers: rl.headers });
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

  const res = await updateParcelDoor({
    blockHeight,
    doorId,
    ownerAddress: gate.walletAddress,
    body,
  });
  if (!res.ok) {
    return doorError(res.error, res.status, { code: res.code, headers: rl.headers });
  }

  return doorSuccess(res.data, res.status, { ...rl.headers, ...NO_STORE_HEADERS });
}
