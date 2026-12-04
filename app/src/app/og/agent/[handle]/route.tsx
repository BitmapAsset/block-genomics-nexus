/**
 * Open Graph share card for a public agent profile (`/agent/{handle}`),
 * 1200×630. `/og/agent/{handle}.png` is the same card.
 *
 * Only handles that exist get a card: an unknown handle is a 404, exactly like
 * the profile page itself, so a typo or a guessed handle never unfurls as if it
 * were a real agent. Reads only
 * public profile fields (handle, display name, anchor block, verified).
 */

import { ImageResponse } from 'next/og';
import { readAgentCardFacts, type AgentCardFacts } from '@/lib/agent-card';
import { HANDLE_RE, normalizeHandle } from '@/lib/handle';
import { enforceRateLimit } from '@/lib/api-rate-limit';

export const runtime = 'nodejs';

const WIDTH = 1200;
const HEIGHT = 630;

const NOT_FOUND = () =>
  new Response('Not found', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });

export async function GET(request: Request, { params }: { params: Promise<{ handle: string }> }) {
  const rl = await enforceRateLimit(request, { bucket: 'og-agent-handle', limit: 30 });
  if (rl.response) return rl.response;

  const { handle: rawParam } = await params;
  // Next already decodes path params once; calling decodeURIComponent again
  // throws URIError (500) on %25 or malformed escapes, and diverges from page.tsx.
  const handle = normalizeHandle(rawParam.replace(/\.png$/i, ''));
  if (!HANDLE_RE.test(handle)) return NOT_FOUND();

  let facts: AgentCardFacts | null;
  try {
    facts = await readAgentCardFacts(handle);
  } catch {
    // The database did not answer: no card, and nothing cached.
    return new Response('Unavailable', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  if (!facts) return NOT_FOUND();

  const trimmed = facts.displayName ? facts.displayName.trim() : '';
  const name = trimmed ? Array.from(trimmed).slice(0, 40).join('') : `@${facts.handle}`;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          background: '#0a0a0f',
          color: '#e2e8f0',
          padding: 64,
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', fontSize: 28, color: '#66ccff', letterSpacing: 4 }}>BLOCK GENOMICS · AGENT</div>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', fontSize: 84, fontWeight: 800 }}>{name}</div>
          <div style={{ display: 'flex', fontSize: 40, color: '#a855f7', marginTop: 12 }}>@{facts.handle}</div>
        </div>
        <div style={{ display: 'flex', fontSize: 30, color: '#94a3b8' }}>
          {facts.anchorBlock !== null ? `Anchored to block ${facts.anchorBlock.toLocaleString('en-US')}` : 'Bitcoin agent profile'}
          {facts.verified ? ' · Verified' : ''}
        </div>
      </div>
    ),
    {
      width: WIDTH,
      height: HEIGHT,
      headers: { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400' },
    },
  );
}
