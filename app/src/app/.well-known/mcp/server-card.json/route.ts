/**
 * Static MCP server card — https://blockgenomics.io/.well-known/mcp/server-card.json
 *
 * Lets a directory read our name, version and tool surface without opening an
 * MCP session. Smithery falls back to this when its scanner cannot reach the
 * endpoint (WAF, rate limit, transient 5xx), and the shape is the one proposed
 * in SEP-1649, so it is not Smithery-specific.
 *
 * Generated from the same catalog the endpoint serves, so it cannot drift from
 * the real tool list the way a checked-in JSON file would.
 */

import { SERVER_INFO, bgTools } from '@/lib/mcp/server';
import { createCall } from '@/lib/mcp/client';
import { mcpToolEntry } from '@/lib/mcp/manifest';

export const dynamic = 'force-static';

const CANONICAL_BASE = 'https://blockgenomics.io';

export function GET() {
  // The catalog is built around a call function it never invokes here; only the
  // declarative half (name, description, schema) is read.
  const tools = bgTools(createCall({ base: CANONICAL_BASE })).map(mcpToolEntry);

  return Response.json(
    {
      serverInfo: SERVER_INFO,
      // Connecting is open (`required: false`): an anonymous tools/list gets
      // every tool and the read tools answer. The verified-session tools
      // (bg_vfy_) and the agent runtime tools (bg_agent_) read a bearer token
      // off the connection when called, so `bearer` is the one scheme a caller
      // may send; it matches the Authorization header that mcp.json's remote
      // declares. The signed-write tools need no header: each call carries a
      // per-action BIP-322 signature in its input.
      authentication: { required: false, schemes: ['bearer'] },
      tools,
      resources: [],
      prompts: [],
    },
    {
      headers: {
        'Cache-Control': 'public, max-age=300, s-maxage=3600',
        'Access-Control-Allow-Origin': '*',
      },
    },
  );
}
