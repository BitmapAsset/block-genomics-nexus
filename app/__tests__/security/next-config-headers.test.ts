/**
 * Response headers set in next.config.ts: no `x-powered-by`, and the CSP value
 * is exactly what it was (the nonce CSP is its own wave, with a report-only
 * phase first). The CSP is compared by digest and length so this file does not
 * carry a second copy of the policy.
 */

import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import nextConfig from '../../next.config';

type HeaderEntry = { source: string; headers: Array<{ key: string; value: string }> };

/** Every X-Frame-Options value in a list of header entries. */
function frameOptions(entries: HeaderEntry[]): string[] {
  return entries.flatMap((e) => e.headers.filter((h) => h.key.toLowerCase() === 'x-frame-options').map((h) => h.value));
}

/** sha256 of the CSP value at 3ef46497 (313 characters). */
const CSP_DIGEST = '104b98356e58a121608cffb45cbecddcf2fbb576ca5cca7adea84e88a8222b0d';

describe('next.config.ts headers', () => {
  it('does not send x-powered-by', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });

  it('keeps the Content-Security-Policy value unchanged', async () => {
    const entries = await nextConfig.headers!();
    const all = entries.find((e) => e.source === '/(.*)')!;
    const csp = all.headers.filter((h) => h.key === 'Content-Security-Policy');
    expect(csp).toHaveLength(1);
    expect(csp[0].value).toHaveLength(313);
    expect(createHash('sha256').update(csp[0].value).digest('hex')).toBe(CSP_DIGEST);
    expect(csp[0].value).toContain("script-src 'self' 'unsafe-eval' 'unsafe-inline'");
  });

  // The CSP says frame-ancestors 'none'; X-Frame-Options must not say less
  // (SAMEORIGIN let the site frame itself, for browsers that read only XFO).
  it('sends X-Frame-Options: DENY, in line with frame-ancestors none', async () => {
    const entries = (await nextConfig.headers!()) as HeaderEntry[];
    const values = frameOptions(entries);
    expect(values).toEqual(['DENY']);
    const all = entries.find((e) => e.source === '/(.*)')!;
    const csp = all.headers.find((h) => h.key === 'Content-Security-Policy')!;
    expect(csp.value).toContain("frame-ancestors 'none'");
  });
});

describe('vercel.json headers', () => {
  it('sends X-Frame-Options: DENY too, so the two header sources agree', () => {
    const vercel = JSON.parse(readFileSync(path.join(__dirname, '../../vercel.json'), 'utf8')) as {
      headers: HeaderEntry[];
    };
    expect(frameOptions(vercel.headers)).toEqual(['DENY']);
  });
});
