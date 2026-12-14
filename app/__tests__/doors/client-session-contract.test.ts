/**
 * Contract: `startBlockSession` (lib/doors/client.ts) against the REAL
 * `/api/v1/session/start` and `/api/v1/session/verify` routes. Seams mocked as
 * in __tests__/security/session-verify-heights.test.ts (signature check, nonce
 * store, chain lookup, session minting, rate counter); the routes, their
 * envelopes, statuses and texts are the real ones.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number; headers?: Record<string, string> }) => ({
      body,
      status: init?.status ?? 200,
      headers: new Map(Object.entries(init?.headers ?? {})),
      json: async () => body,
    }),
  },
  NextRequest: class {},
}));
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('@/lib/bip322', () => ({
  verifyBip322: (_a: string, _m: string, sig: string) => typeof sig === 'string' && sig.startsWith('VALID_SIG_'),
}));
jest.mock('@/lib/challenges', () => ({
  issueChallenge: async (nonce: string) => ({ nonce, expiresAt: new Date(Date.now() + 5 * 60_000) }),
  cleanupChallenges: async () => undefined,
  challengeText: (...a: unknown[]) => jest.requireActual('@/lib/challenges').challengeText(...a),
  consumeChallengeFromMessage: async () => true,
}));
let mockDenyRate = false;
jest.mock('@/lib/rate-limit-db', () => ({
  rateLimitDurable: async (_k: string, limit: number) =>
    mockDenyRate
      ? { allowed: false, count: limit + 1, limit, resetAt: Date.now() + 42_000, retryAfterSec: 42 }
      : { allowed: true, count: 1, limit, resetAt: Date.now() + 60_000, retryAfterSec: 60 },
  clientIpFrom: () => '127.0.0.1',
  cleanupRateLimits: async () => undefined,
}));
const mockMint = jest.fn(async (walletAddress: string, verifiedBlocks: number[]) => ({
  token: 'bg_vfy_contract_test',
  session: { tokenPrefix: 'bg_vfy_co', walletAddress, verifiedBlocks, expiresAt: new Date(Date.now() + 86_400_000) },
}));
jest.mock('@/lib/verified-sessions', () => ({
  ...jest.requireActual('@/lib/verified-sessions'),
  mintVerifiedSession: (...a: unknown[]) => mockMint(...(a as [string, number[]])),
  cleanupSessions: async () => undefined,
}));
jest.mock('@/lib/ownership-gate', () => ({ VERIFY_STEPS: ['step'] }));
jest.mock('@/lib/onchain/bitmap-ownership', () => ({
  verifyBlockOwnedBy: async (wallet: string) =>
    wallet === 'bc1qfakeowner000000000000000000000000000001'
      ? { verified: true, inscriptionId: 'insc_test_i0' }
      : { verified: false, reason: 'This wallet does not hold the block' },
}));
jest.mock('@/lib/activity', () => ({ logActivity: () => undefined }));
jest.mock('@/lib/block-event-emitters', () => ({ emitDeedVerified: async () => undefined, walletProofOf: () => ({ scheme: 'bip322' }) }));
jest.mock('@/lib/block-summary', () => ({ isAboveTip: async () => false }));
jest.mock('@/lib/onchain/deed', () => ({
  peekCanonicalDeed: async () => null,
  isDeedResolving: () => false,
  canonicalDeedFor: async () => ({ verdict: 'undetermined' }),
}));

import { POST as postStart } from '@/app/api/v1/session/start/route';
import { POST as postVerify } from '@/app/api/v1/session/verify/route';
import { startBlockSession, type KnockPhase } from '@/lib/doors/client';

const HEIGHT = 720143;
const FAKE_OWNER = 'bc1qfakeowner000000000000000000000000000001';
const FAKE_STRANGER = 'bc1qfakestranger000000000000000000000000005';

const calls: string[] = [];

async function routeFetch(input: unknown, init?: RequestInit): Promise<Response> {
  const path = String(input);
  calls.push(path);
  if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  const req: any = { url: `http://localhost${path}`, headers: { get: () => null }, json: async () => body };
  let res: any;
  if (path === '/api/v1/session/start') res = await postStart(req);
  else if (path === '/api/v1/session/verify') res = await postVerify(req);
  else throw new Error(`no route for ${path}`);
  const map: Map<string, string> = res.headers;
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    headers: { get: (n: string) => map.get(n) ?? null },
    json: res.json,
  } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  mockDenyRate = false;
  mockMint.mockClear();
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('@/lib/signin-deed-checks').__resetSigninDeedChecksForTest();
  } catch {
    // not present
  }
  global.fetch = jest.fn(routeFetch) as unknown as typeof fetch;
});

describe('startBlockSession ↔ real session routes', () => {
  it('R3-N4 the holder gets a token for this block, through the phases asking, signing, checking', async () => {
    const phases: KnockPhase[] = [];
    const signed: string[] = [];
    const r = await startBlockSession({
      height: HEIGHT,
      walletAddress: FAKE_OWNER,
      signMessage: async (m) => {
        signed.push(m);
        return 'VALID_SIG_session';
      },
      onPhase: (p) => phases.push(p),
    });
    expect(r).toEqual({ kind: 'ok', token: 'bg_vfy_contract_test' });
    expect(phases).toEqual(['asking', 'signing', 'checking']);
    expect(signed[0]).toContain(`Address: ${FAKE_OWNER}`);
    expect(mockMint).toHaveBeenCalledWith(FAKE_OWNER, [HEIGHT], expect.anything());
  });

  it('a wallet that does not hold the block: the real refusal text', async () => {
    const r = await startBlockSession({ height: HEIGHT, walletAddress: FAKE_STRANGER, signMessage: async () => 'VALID_SIG_x' });
    expect(r).toEqual({ kind: 'error', message: 'No claimed block could be verified as owned by this wallet' });
  });

  it('a bad signature: the real 401 text', async () => {
    const r = await startBlockSession({ height: HEIGHT, walletAddress: FAKE_OWNER, signMessage: async () => 'NOT_VALID' });
    expect(r).toEqual({ kind: 'error', message: 'Invalid signature' });
  });

  it('R3-N3 a real 429 from session/start reads as a plain wait line with its Retry-After', async () => {
    mockDenyRate = true;
    const r = await startBlockSession({ height: HEIGHT, walletAddress: FAKE_OWNER, signMessage: async () => 'VALID_SIG_x' });
    expect(r).toEqual({ kind: 'error', message: 'Too many tries in a short time. Wait 42 seconds and try again.' });
  });

  it('R3-N2 aborted while the wallet prompt is open: no session/verify request', async () => {
    const ctl = new AbortController();
    const r = await startBlockSession({
      height: HEIGHT,
      walletAddress: FAKE_OWNER,
      signal: ctl.signal,
      signMessage: async () => {
        ctl.abort();
        return 'VALID_SIG_late';
      },
    });
    expect(r).toEqual({ kind: 'aborted' });
    expect(calls).toEqual(['/api/v1/session/start']);
  });

  it('R3-N2 aborted before it starts: no request and no wallet prompt', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const sign = jest.fn(async () => 'VALID_SIG_x');
    const r = await startBlockSession({ height: HEIGHT, walletAddress: FAKE_OWNER, signal: ctl.signal, signMessage: sign });
    expect(r).toEqual({ kind: 'aborted' });
    expect(calls).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });
});
