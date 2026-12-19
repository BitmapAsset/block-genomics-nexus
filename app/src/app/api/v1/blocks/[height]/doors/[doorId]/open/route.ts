/**
 * POST /api/v1/blocks/[height]/doors/[doorId]/open
 *
 * Verify visitor knock message + BIP-322 signature, atomically consume the
 * one-time challenge nonce, evaluate live on-chain access policy fail-closed,
 * transactionally lock the door and append a chained `DoorVisitLog` row, and
 * ONLY after commit return `{ open: true, authMethod, insidePayload, receipt }`
 * (or 403 on deny / 503 on any indexer or DB error).
 */

import { type NextRequest } from 'next/server';
import { AUTH_VERIFY_LIMIT, enforceRateLimit } from '@/lib/api-rate-limit';
import { INVALID_BLOCK_HEIGHT_MESSAGE, parseBlockHeight } from '@/lib/block-height';
import {
  doorError,
  doorsDisabledWriteResponse,
  doorSuccess,
  isDoorEnabled,
  isValidDoorId,
  NO_STORE_HEADERS,
  openDoor,
  parseJsonObject,
} from '@/lib/doors/server';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ height: string; doorId: string }> }
) {
  const rl = await enforceRateLimit(req, {
    bucket: 'v1-blocks-doors-open',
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

  const res = await openDoor({
    blockHeight,
    doorId,
    body,
  });
  if (!res.ok) {
    return doorError(res.error, res.status, { code: res.code, headers: rl.headers });
  }

  return doorSuccess(res.data, res.status, { ...rl.headers, ...NO_STORE_HEADERS });
}
