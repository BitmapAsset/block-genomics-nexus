/**
 * GET /api/v1/blocks/[height]/doors/[doorId]/log
 *
 * Owner-only visit log for a parcel door, returning signed `DoorVisitLog` rows
 * plus the `chainValid` hash-chain verification result.
 *
 * Query: `limit` (1..200, default 100). Default order is ascending `seq` with
 * `after=<seq>` paging. `order=desc` returns the newest rows first with
 * `before=<seq>` paging; its `chainValid` covers the rows on that page and their
 * link to the row before the oldest one.
 * Visitor wallets are never exposed on public endpoints.
 */

import { type NextRequest } from 'next/server';
import { enforceRateLimit, WORLD_WRITE_LIMIT } from '@/lib/api-rate-limit';
import { INVALID_BLOCK_HEIGHT_MESSAGE, parseBlockHeight } from '@/lib/block-height';
import { gateDenialResponse, requireVerifiedBlock } from '@/lib/ownership-gate';
import { DOOR_LOG_PAGE_MAX } from '@/lib/doors/types';
import {
  doorError,
  doorSuccess,
  getDoorVisitLogs,
  isDoorEnabled,
  isValidDoorId,
  NO_STORE_HEADERS,
} from '@/lib/doors/server';

const DEFAULT_LOG_LIMIT = 100;

function parseQueryInt(raw: string | null, min: number, max: number): number | null | 'bad' {
  if (raw === null || raw === '') return null;
  if (!/^\d+$/.test(raw)) return 'bad';
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : 'bad';
}

function getSearchParams(req: NextRequest): URLSearchParams | null {
  if (req.nextUrl && req.nextUrl.searchParams) {
    return req.nextUrl.searchParams;
  }
  if (typeof req.url === 'string' && req.url.length > 0) {
    try {
      return new URL(req.url, 'http://localhost').searchParams;
    } catch {
      return null;
    }
  }
  return null;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ height: string; doorId: string }> }
) {
  const rl = await enforceRateLimit(req, {
    bucket: 'v1-blocks-doors-log',
    limit: WORLD_WRITE_LIMIT,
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
    return doorSuccess({ enabled: false, logs: [], chainValid: true }, 200, {
      ...rl.headers,
      ...NO_STORE_HEADERS,
    });
  }

  const gate = await requireVerifiedBlock(req, blockHeight);
  if (!gate.ok || !gate.walletAddress) {
    return gateDenialResponse(gate);
  }

  const searchParams = getSearchParams(req);
  const after = parseQueryInt(searchParams?.get('after') ?? null, 0, 2_147_483_647);
  const before = parseQueryInt(searchParams?.get('before') ?? null, 1, 2_147_483_647);
  const limit = parseQueryInt(searchParams?.get('limit') ?? null, 1, DOOR_LOG_PAGE_MAX);
  const rawOrder = searchParams?.get('order') ?? null;
  if (rawOrder !== null && rawOrder !== 'asc' && rawOrder !== 'desc') {
    return doorError('order must be asc or desc', 400, { headers: rl.headers });
  }
  const order: 'asc' | 'desc' = rawOrder === 'desc' ? 'desc' : 'asc';
  if (after === 'bad') {
    return doorError('after must be a non-negative integer seq', 400, { headers: rl.headers });
  }
  if (before === 'bad') {
    return doorError('before must be a positive integer seq', 400, { headers: rl.headers });
  }
  if (order === 'desc' && after !== null) {
    return doorError('after is only allowed with order=asc; use before with order=desc', 400, { headers: rl.headers });
  }
  if (order === 'asc' && before !== null) {
    return doorError('before is only allowed with order=desc', 400, { headers: rl.headers });
  }
  if (limit === 'bad') {
    return doorError(`limit must be an integer from 1 to ${DOOR_LOG_PAGE_MAX}`, 400, {
      headers: rl.headers,
    });
  }

  const res = await getDoorVisitLogs({
    blockHeight,
    doorId,
    after,
    limit: limit ?? DEFAULT_LOG_LIMIT,
    ...(order === 'desc' ? { order, before } : {}),
  });
  if (!res.ok) {
    return doorError(res.error, res.status, { code: res.code, headers: rl.headers });
  }

  return doorSuccess(res.data, res.status, { ...rl.headers, ...NO_STORE_HEADERS });
}
