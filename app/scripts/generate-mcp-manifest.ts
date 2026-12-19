/**
 * Regenerate `public/.well-known/mcp.json` from the MCP tool catalog, and the
 * byte-identical copy the `block-genomics-connect` SDK ships
 * (`sdk/agent-connect/mcp.json`).
 *
 *   npm run mcp:manifest
 *
 * The content comes from buildMcpManifest() in src/lib/mcp/manifest.ts — edit
 * the copy there, then re-run this. __tests__/contract/mcp-manifest-drift.test.ts
 * fails in CI while either checked-in file and the builder disagree.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderMcpManifest } from '../src/lib/mcp/manifest';

const app = join(import.meta.dirname, '..');
const outputs = [
  join(app, 'public', '.well-known', 'mcp.json'),
  join(app, '..', 'sdk', 'agent-connect', 'mcp.json'),
];
const next = renderMcpManifest();

for (const out of outputs) {
  const rel = out.slice(join(app, '..').length + 1);
  if (existsSync(out) && readFileSync(out, 'utf8') === next) {
    console.log(`[mcp-manifest] ${rel} already up to date`);
  } else {
    writeFileSync(out, next);
    console.log(`[mcp-manifest] wrote ${rel} (${JSON.parse(next).tools.length} tools)`);
  }
}
