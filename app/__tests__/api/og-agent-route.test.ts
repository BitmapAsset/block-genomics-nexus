/**
 * `GET /og/agent/[handle]` (and `.png`): a share card only for a handle someone
 * holds; an unknown handle (e.g. a handle nobody holds) is a 404,
 * the same as /agent/{handle}.
 */
const mockImageResponse = jest.fn();
jest.mock('next/og', () => ({
  ImageResponse: class {
    public status = 200;
    public headers: Record<string, string>;
    constructor(element: unknown, options: { headers?: Record<string, string> }) {
      mockImageResponse(element, options);
      this.headers = options.headers ?? {};
    }
  },
}));

const profiles: Record<string, unknown> = {
  test_agent_alpha: { handle: 'test_agent_alpha', displayName: 'Test Agent Alpha', blockHeight: 840000, verified: true },
  test_agent_emoji: { handle: 'test_agent_emoji', displayName: 'A'.repeat(39) + '\u{1F9EC}', blockHeight: 840001, verified: true },
};
const users: Record<string, unknown> = {
  test_agent_beta: { handle: 'test_agent_beta', displayName: null, anchorBlock: null, verified: true },
  test_agent_unverified: { handle: 'test_agent_unverified', displayName: 'Unverified Agent', anchorBlock: null, verified: false },
};
let dbDown = false;
const mockProfileFindUnique = jest.fn(async ({ where }: { where: { handle: string } }) => {
  if (dbDown) throw new Error('db down');
  return profiles[where.handle] ?? null;
});
const mockUserFindUnique = jest.fn(async ({ where }: { where: { handle: string } }) => {
  if (dbDown) throw new Error('db down');
  return users[where.handle] ?? null;
});

jest.mock('@/lib/prisma', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { memoryRateLimiter } = require('../helpers/rate-limit-memory');
  const limiter = memoryRateLimiter();
  const client = {
    $queryRaw: limiter.$queryRaw,
    __limiter: limiter,
    blockProfile: { findUnique: (...a: unknown[]) => mockProfileFindUnique(...(a as [{ where: { handle: string } }])) },
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...(a as [{ where: { handle: string } }])) },
  };
  return { __esModule: true, default: client, prisma: client };
});

import prisma from '@/lib/prisma';
import { GET } from '@/app/og/agent/[handle]/route';
import { generateMetadata as agentLayoutMetadata } from '@/app/(site)/agent/[handle]/layout';

const limiter = (prisma as unknown as { __limiter: { reset(): void } }).__limiter;

async function card(handle: string) {
  return (await GET(new Request(`http://localhost:3110/og/agent/${encodeURIComponent(handle)}`), {
    params: Promise.resolve({ handle }),
  })) as unknown as Response;
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

beforeEach(() => {
  limiter.reset();
  mockImageResponse.mockReset();
  mockProfileFindUnique.mockClear();
  mockUserFindUnique.mockClear();
  dbDown = false;
});

it('renders a card for a block profile handle, with or without .png', async () => {
  expect((await card('test_agent_alpha')).status).toBe(200);
  expect((await card('test_agent_alpha.png')).status).toBe(200);
  expect((await card('Test_Agent_Alpha.PNG')).status).toBe(200);
  expect(mockImageResponse).toHaveBeenCalledTimes(3);
});

it('renders a card for a user handle', async () => {
  expect((await card('test_agent_beta')).status).toBe(200);
});

it('truncates long display names by code point without splitting an emoji', async () => {
  const res = await card('test_agent_emoji');
  expect(res.status).toBe(200);
  const tree = JSON.stringify(mockImageResponse.mock.calls[0][0]);
  expect(hasLoneSurrogate(tree)).toBe(false);
  expect(tree).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
  expect(tree).toContain('A'.repeat(39));
  // 39 'A's + 1 emoji = 40 code points, so the whole emoji stays intact.
  expect(tree).toContain('\u{1F9EC}');
});

it('404s an unknown handle without rendering', async () => {
  const res = await card('no_such_agent.png');
  expect(res.status).toBe(404);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(mockImageResponse).not.toHaveBeenCalled();
});

it.each([
  '%',
  '%E0%A4%A',
  '..%2F..%2Fetc',
  '../x',
  'a.b',
  'a'.repeat(31),
  'a'.repeat(500),
  '',
  '.png',
])('404s malformed handle %j before touching the database', async (bad) => {
  const res = await card(bad);
  expect(res.status).toBe(404);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(mockProfileFindUnique).not.toHaveBeenCalled();
  expect(mockUserFindUnique).not.toHaveBeenCalled();
  expect(mockImageResponse).not.toHaveBeenCalled();
});

it('503 no-store when the database does not answer', async () => {
  dbDown = true;
  const res = await card('test_agent_alpha');
  expect(res.status).toBe(503);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
});

it('omits Verified from the card when verified is false', async () => {
  const res = await card('test_agent_unverified');
  expect(res.status).toBe(200);
  const tree = JSON.stringify(mockImageResponse.mock.calls[0][0]);
  expect(tree).toContain('Unverified Agent');
  expect(tree).not.toContain('Verified');
});

it('wires agent layout openGraph and twitter share images to /og/agent/<handle> with neutral description', async () => {
  const meta = await agentLayoutMetadata({ params: Promise.resolve({ handle: 'test_agent_unverified' }) });
  const og = meta.openGraph as { images?: Array<{ url?: string }>; description?: string };
  const tw = meta.twitter as { images?: string[]; description?: string };
  expect(og?.images?.[0]?.url).toBe('/og/agent/test_agent_unverified');
  expect(tw?.images?.[0]).toBe('/og/agent/test_agent_unverified');
  expect(og?.description).not.toMatch(/\bverified\b/i);
  expect(tw?.description).not.toMatch(/\bverified\b/i);
});
