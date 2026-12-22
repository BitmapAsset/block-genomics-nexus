/**
 * Eleven routes send a library result's text on a 5xx with `error(..., { expose: true })`
 * (harden1, M3). That is safe only while every 5xx those libraries return carries a
 * written literal, never a caught error's text. This pins it, two ways:
 *   1. behaviour: each function, driven into its 5xx branch with a dependency that
 *      fails with secret-looking text, returns exactly the known literal;
 *   2. source: every `status: 5xx` in the function's body is followed by a reason
 *      from the known set, and the only non-literal status is the known pass-through.
 * A change that puts `e.message` (or any other text) on one of those 5xx results
 * fails here: then either keep the literal or drop `expose: true` at the routes.
 * Libraries: authenticateSession, requireLiveBlockOwner, authorizeExperienceWrite.
 */

import { readFileSync } from 'fs';
import path from 'path';

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {}, prisma: {} }));
jest.mock('next/server', () => ({ NextResponse: { json: (body: unknown, init?: unknown) => ({ body, init }) } }));
jest.mock('@/lib/onchain/bitmap-ownership', () => ({
  verifyBlockOwnedBy: async () => ({ verified: false, unavailable: true, reason: 'connect ECONNREFUSED indexer.internal:8080' }),
  verifyInscriptionOwnership: async () => ({ verified: false, unavailable: true, reason: 'connect ECONNREFUSED indexer.internal:8080' }),
}));
jest.mock('@/lib/agent-protocol', () => ({ verifyAgentSignature: () => true }));
jest.mock('@/lib/challenges', () => ({ consumeChallenge: async () => true, consumeChallengeFromMessage: async () => true }));

const SECRET = 'connect ECONNREFUSED db.internal:5432 apikey=sk_live_123';

import { authenticateSession } from '@/lib/verified-sessions';
import { requireLiveBlockOwner } from '@/lib/ownership-gate';
import { authorizeExperienceWrite } from '@/lib/experience-ownership';

/** The complete set of 5xx reasons each library may return. */
const SESSION_5XX = ['Session verification temporarily unavailable'];
const OWNER_5XX = ['On-chain ownership could not be confirmed right now. Retry shortly.'];

const WALLET = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const TOKEN = 'bg_vfy_' + 'a'.repeat(64);

describe('behaviour: the 5xx branch returns the literal, not the failure text', () => {
  it.each([
    ['an Error', () => new Error(SECRET)],
    ['a string', () => SECRET],
    ['a null-prototype object', () => Object.assign(Object.create(null), { message: SECRET })],
  ])('authenticateSession, lookup throws %s', async (_label, make) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await authenticateSession(TOKEN, { lookup: async () => { throw make(); } });
    warn.mockRestore();
    expect(r).toMatchObject({ ok: false, status: 503 });
    expect(SESSION_5XX).toContain(r.reason);
    expect(JSON.stringify(r)).not.toContain('ECONNREFUSED');
  });

  it('requireLiveBlockOwner, the indexer is unavailable with a reason of its own', async () => {
    const r = await requireLiveBlockOwner(WALLET, 840000, {
      verifyOwnership: async () => ({ verified: false, unavailable: true, reason: SECRET }),
    });
    expect(r).toMatchObject({ ok: false, status: 503 });
    expect(OWNER_5XX).toContain(r.reason);
    expect(JSON.stringify(r)).not.toContain('ECONNREFUSED');
  });

  it('authorizeExperienceWrite, the live ownership check is unavailable', async () => {
    const r = await authorizeExperienceWrite({
      walletAddress: WALLET,
      blockHeight: 840000,
      signature: 'sig',
      challenge: 'nonce',
      purpose: 'experience-manage',
      action: 'experience.update' as never,
      method: 'PATCH',
      path: '/api/v1/experiences/e1',
      manifestHash: 'h',
    });
    expect(r).toMatchObject({ ok: false, status: 503 });
    expect(r.ok === false && OWNER_5XX.includes(r.error)).toBe(true);
    expect(JSON.stringify(r)).not.toContain('ECONNREFUSED');
  });
});

/** The body of `export (async )?function <name>(` up to its closing brace at column 0. */
function functionBody(file: string, name: string): string {
  const src = readFileSync(path.join(__dirname, '../../src/lib', file), 'utf8');
  const start = src.search(new RegExp(`export (async )?function ${name}\\(`));
  if (start === -1) throw new Error(`${name} not found in ${file}`);
  const end = src.indexOf('\n}\n', start);
  return src.slice(start, end === -1 ? undefined : end);
}

/** For each `status: 5xx` in `body`: the reason/error value of the same object literal, as written. */
function fiveHundredReasons(body: string): string[] {
  const out: string[] = [];
  const re = /status:\s*5\d\d\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const rest = body.slice(m.index, body.indexOf('}', m.index));
    const v = /(?:reason|error):\s*([^,\n}]+)/.exec(rest);
    out.push(v ? v[1].trim() : '<none>');
  }
  return out;
}

/** Every `status: <identifier>` (a status not written as a number). */
function variableStatuses(body: string): string[] {
  return [...body.matchAll(/status:\s*([A-Za-z_][\w.]*)/g)].map((m) => m[1]);
}

const quoted = (list: string[]) => list.map((s) => `'${s}'`);

describe('source: every 5xx result in these functions is one of the pinned literals', () => {
  it('authenticateSession (verified-sessions.ts)', () => {
    const body = functionBody('verified-sessions.ts', 'authenticateSession');
    expect(fiveHundredReasons(body)).toEqual(quoted(SESSION_5XX));
    expect(variableStatuses(body)).toEqual([]);
  });

  it('requireLiveBlockOwner (ownership-gate.ts)', () => {
    const body = functionBody('ownership-gate.ts', 'requireLiveBlockOwner');
    expect(fiveHundredReasons(body)).toEqual(quoted(OWNER_5XX));
    expect(variableStatuses(body)).toEqual([]);
  });

  it('authorizeExperienceWrite and the functions it returns from (experience-ownership.ts, experience-integrity.ts)', () => {
    for (const [file, name] of [
      ['experience-ownership.ts', 'authorizeExperienceWrite'],
      ['experience-ownership.ts', 'verifyExperienceOwnerGate'],
      ['experience-integrity.ts', 'verifySignedManifest'],
    ] as const) {
      const body = functionBody(file, name);
      expect({ name, reasons: fiveHundredReasons(body), vars: variableStatuses(body) }).toEqual({ name, reasons: [], vars: [] });
    }
    // The one pass-through: requireLiveBlockOwner's status and reason, pinned above.
    const passThrough = functionBody('experience-ownership.ts', 'verifyLiveBlockOwnership');
    expect(variableStatuses(passThrough)).toEqual(['gate.status']);
    expect(passThrough).toContain('const gate = await requireLiveBlockOwner(walletAddress, blockHeight);');
  });
});
