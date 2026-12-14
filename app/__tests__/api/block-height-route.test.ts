/**
 * `GET /api/v1/block/[height]` — legacy single-block endpoint.
 *
 * Pins block-scoped owner handle parity with `/api/v1/blocks/[height]` and
 * `/api/v1/profiles/by-block/[height]`.
 */

const mockFindUnique = jest.fn();
const mockProfileFindMany = jest.fn();

jest.mock('@/lib/prisma', () => ({
  __esModule: true,
  prisma: {
    block: {
      findUnique: (...a: unknown[]) => mockFindUnique(...(a as [])),
    },
    blockProfile: {
      findMany: (...a: unknown[]) => mockProfileFindMany(...(a as [])),
    },
  },
}));

jest.mock('@/lib/api-rate-limit', () => ({
  enforceRateLimit: async () => ({ response: null, headers: {} }),
  PUBLIC_READ_LIMIT: 120,
}));

jest.mock('next/server', () => {
  class NextResponse {
    constructor(
      public body: unknown,
      public status: number,
      public headers: Record<string, string>,
    ) {}
    static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      return new NextResponse(body, init?.status ?? 200, init?.headers ?? {});
    }
  }
  return { NextResponse, NextRequest: class {} };
});

import { GET } from '@/app/api/v1/block/[height]/route';

/* eslint-disable @typescript-eslint/no-explicit-any */

const OWNER_WALLET = 'bc1pownerwallet0000000000000000000000000000000000000000000';
const OTHER_WALLET = 'bc1potherwallet0000000000000000000000000000000000000000000';

const req = () => ({ headers: { get: () => null } }) as any;
const call = (height: string) => GET(req(), { params: Promise.resolve({ height }) }) as any;

const ownedBlock = (over: Record<string, unknown> = {}) => ({
  height: 720143,
  ownerAddress: OWNER_WALLET,
  owner: {
    walletAddress: OWNER_WALLET,
    handle: 'global_owner',
    tier: 1,
  },
  ...over,
});

beforeEach(() => {
  mockFindUnique.mockReset().mockResolvedValue(null);
  mockProfileFindMany.mockReset().mockResolvedValue([]);
});

describe('GET /api/v1/block/[height] owner identity resolution', () => {
  it('prefers the block-scoped profile handle for the owner wallet and keeps accountHandle', async () => {
    mockFindUnique.mockResolvedValue(ownedBlock());
    mockProfileFindMany.mockResolvedValue([
      { walletAddress: OWNER_WALLET, handle: 'block_720143_owner' },
    ]);

    const res = await call('720143');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.owner.handle).toBe('block_720143_owner');
    expect(res.body.data.owner.accountHandle).toBe('global_owner');
    expect(mockProfileFindMany).toHaveBeenCalledWith({
      where: { blockHeight: 720143, walletAddress: OWNER_WALLET },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
      select: { walletAddress: true, handle: true },
    });
  });

  it('ignores a block profile belonging to another wallet', async () => {
    mockFindUnique.mockResolvedValue(ownedBlock());
    mockProfileFindMany.mockResolvedValue([
      { walletAddress: OTHER_WALLET, handle: 'previous_owner' },
    ]);

    const res = await call('720143');

    expect(res.status).toBe(200);
    expect(res.body.data.owner.handle).toBe('global_owner');
    expect(res.body.data.owner.accountHandle).toBe('global_owner');
  });

  it('keeps the user handle when no block profile exists', async () => {
    mockFindUnique.mockResolvedValue(ownedBlock());
    mockProfileFindMany.mockResolvedValue([]);

    const res = await call('720143');

    expect(res.status).toBe(200);
    expect(res.body.data.owner.handle).toBe('global_owner');
    expect(res.body.data.owner.accountHandle).toBe('global_owner');
  });

  it('keeps the user handle and still returns 200 when the block profile query throws', async () => {
    mockFindUnique.mockResolvedValue(ownedBlock());
    mockProfileFindMany.mockRejectedValue(new Error('db unavailable'));

    const res = await call('720143');

    expect(res.status).toBe(200);
    expect(res.body.data.owner.handle).toBe('global_owner');
    expect(res.body.data.owner.accountHandle).toBe('global_owner');
  });

  it('does not query block profiles for an unowned block', async () => {
    mockFindUnique.mockResolvedValue(ownedBlock({ ownerAddress: null, owner: null }));

    const res = await call('720143');

    expect(res.status).toBe(200);
    expect(res.body.data.owner).toBeNull();
    expect(mockProfileFindMany).not.toHaveBeenCalled();
  });

  it('returns 400 for an invalid height and 404 when the block is not found', async () => {
    expect((await call('not-a-number')).status).toBe(400);
    expect((await call('720143')).status).toBe(404);
  });
});
