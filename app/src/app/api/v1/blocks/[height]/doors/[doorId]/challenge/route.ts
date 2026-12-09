/**
 * POST /api/v1/blocks/[height]/doors/[doorId]/challenge
 *
 * Issue a one-time `Challenge` row (`purpose: 'door.enter'`, 5 min TTL) and
 * canonical knock message bound to this block, parcel, door, and visitor.
 * Any visitor (with or without a bitmap) may request a challenge.
 */

import { type NextRequest } from 'next/server';
import { AUTH_VERIFY_LIMIT, enforceRateLimit } from '@/lib/api-rate-limit';
import { INVALID_BLOCK_HEIGHT_MESSAGE, parseBlockHeight } from '@/lib/block-height';
import {
  doorError,
  doorsDisabledWriteResponse,
  doorSuccess,
  isDoorEnabled,
  issueDoorChallenge,
  isValidDoorId,
  NO_STORE_HEADERS,
  parseJsonObject,
} from '@/lib/doors/server';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ height: string; doorId: string }> }
) {
  const rl = await enforceRateLimit(req, {
    bucket: 'v1-blocks-doors-challenge',
    limit: AUTH_VERIFY_LIMIT,
  });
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

  const body = await parseJsonObject(req);
  if (!body) {
    return doorError('Request body must be a JSON object', 400, { headers: rl.headers });
  }

  const res = await issueDoorChallenge({
    blockHeight,
    doorId,
    visitorAddress: body.visitorAddress,
  });
  if (!res.ok) {
    return doorError(res.error, res.status, { code: res.code, headers: rl.headers });
  }

  return doorSuccess(res.data, res.status, { ...rl.headers, ...NO_STORE_HEADERS });
}
