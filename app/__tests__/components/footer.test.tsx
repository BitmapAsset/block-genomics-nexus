/**
 * @jest-environment jsdom
 */

/**
 * Site footer cleanup: no hardcoded "Online" status or pulsing dot, updated
 * tagline, motion-reduce guard on the brand shimmer, and next/link for
 * internal links.
 */

import fs from 'fs';
import path from 'path';
import { render, screen } from '@testing-library/react';

jest.mock('@/hooks/useStats', () => ({
  useStats: (_refreshInterval?: number, initial: unknown = null) => initial,
}));

import Footer from '@/components/Footer';

describe('Footer', () => {
  it('has no "Online" status text or pulsing dot and keeps network counters', () => {
    const { container } = render(
      <Footer initialStats={{ verifiedAgents: 42, blocksVerified: 120, genomesMinted: 120 }} />,
    );
    expect(container.textContent).not.toContain('Online');
    expect(container.querySelector('.animate-pulse')).toBeNull();
    expect(container.textContent).toContain('Agents');
    expect(container.textContent).toContain('42');
    expect(container.textContent).toContain('Blocks Verified');
    expect(container.textContent).toContain('120');
  });

  it('shows the new tagline and drops the February tagline', () => {
    const { container } = render(<Footer />);
    expect(container.textContent).toContain(
      'Every Bitcoin block is land. Prove you hold it, give it a guardian, build on it.',
    );
    expect(container.textContent).not.toContain('Decentralized Bitcoin block verification');
    expect(container.textContent).not.toContain('cryptographic genome extraction');
  });

  it('guards the brand shimmer with motion-reduce:animate-none and no inline animation', () => {
    const { container } = render(<Footer />);
    const brand = [...container.querySelectorAll('span')].find((el) => el.textContent?.trim() === 'Block Genomics');
    expect(brand).toBeTruthy();
    expect(brand!.className).toContain('motion-reduce:animate-none');
    expect(brand!.style.animation).toBe('');
  });

  it('renders internal developer links via next/link', () => {
    render(<Footer />);
    expect(screen.getByRole('link', { name: 'Developer docs' }).getAttribute('href')).toBe('/docs');
    expect(screen.getByRole('link', { name: 'MCP server' }).getAttribute('href')).toBe('/mcp');
    expect(screen.getByRole('link', { name: 'OpenAPI spec' }).getAttribute('href')).toBe('/openapi.json');

    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'components', 'Footer.tsx'), 'utf8');
    expect(src).toMatch(/<Link\b[\s\S]*href=\{link\.href\}/);
    expect(src).not.toMatch(/<a\b[^>]*href=["']\//);
    expect(src).not.toContain('animate-pulse');
  });
});

describe('LandingFooter', () => {
  // The landing page has its own footer. It showed a fixed "Status: Online" row
  // with a pulsing dot that checked nothing; the counters next to it are real.
  const src = fs.readFileSync(
    path.join(__dirname, '../../src/components/landing/LandingFooter.tsx'),
    'utf8',
  );

  it('has no fixed "Online" status row', () => {
    expect(src).not.toMatch(/>\s*Status\s*</);
    expect(src).not.toMatch(/\bOnline\b/);
  });

  it('keeps the live network counters', () => {
    expect(src).toContain('stats.verifiedAgents');
    expect(src).toContain('stats.blocksVerified');
  });
});
