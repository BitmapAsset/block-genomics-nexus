/**
 * next.config.ts must not set Cache-Control on the .well-known route handlers that set their own: Next applies every
 * matching `headers()` entry, and the last match wins over the route's own header. Browser round 4 of the door UI saw
 * /.well-known/door-keys.json served as `public, max-age=0, s-maxage=60, stale-while-revalidate=300` (the page
 * catch-all) instead of the route's `no-store` while no key is configured. The static files in public/.well-known
 * keep the catch-all. Matching as in og-block-route.test.ts (the sources are raw regex groups or `:path*`).
 */

import nextConfig from '../../next.config';

async function cacheControlEntries(path: string): Promise<string[]> {
  const entries = await nextConfig.headers!();
  const out: string[] = [];
  for (const entry of entries) {
    const pattern = new RegExp('^' + entry.source.replace(/:path\*/g, '.*') + '$');
    if (!pattern.test(path)) continue;
    for (const h of entry.headers) if (h.key.toLowerCase() === 'cache-control') out.push(`${entry.source} -> ${h.value}`);
  }
  return out;
}

describe('next.config.ts Cache-Control on .well-known', () => {
  it.each(['/.well-known/door-keys.json', '/.well-known/bg-event-keys.json', '/.well-known/mcp/server-card.json'])(
    '%s: no config entry sets Cache-Control, so the route header stands',
    async (path) => {
      expect(await cacheControlEntries(path)).toEqual([]);
    },
  );

  it.each(['/.well-known/ai-plugin.json', '/.well-known/mcp.json'])('%s (a static file) keeps the page catch-all', async (path) => {
    expect(await cacheControlEntries(path)).toEqual([
      expect.stringContaining('public, max-age=0, s-maxage=60, stale-while-revalidate=300'),
    ]);
  });

  it('a near miss is not excluded: /.well-known/door-keys.json.bak keeps the catch-all', async () => {
    expect(await cacheControlEntries('/.well-known/door-keys.json.bak')).toHaveLength(1);
  });
});
