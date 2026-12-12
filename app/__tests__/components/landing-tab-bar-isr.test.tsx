/**
 * @jest-environment jsdom
 */

/**
 * React #418 on "/": when Next regenerates the landing page (ISR, 5-minute
 * revalidate) the server render sees the pathname "/index". The landing tab bar
 * used to derive its active tab from usePathname(), so the regenerated HTML had
 * Home inactive (no indicator <span>) while the browser at "/" rendered it
 * active: a structural hydration mismatch. The bar now marks Home active on
 * its own, whatever pathname the render sees.
 */

import { renderToString } from 'react-dom/server';

let mockPath = '/';
jest.mock('next/navigation', () => ({ usePathname: () => mockPath }));
jest.mock('next/link', () => {
  const Link = ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  );
  return { __esModule: true, default: Link };
});

import LandingBottomTabBar from '@/components/landing/LandingBottomTabBar';

const homeTab = (html: string) => /<a [^>]*href="\/"[^>]*>.*?<\/a>/.exec(html)?.[0] ?? '';

describe('landing tab bar server HTML', () => {
  it('is the same whether the render sees "/" or "/index"', () => {
    mockPath = '/';
    const atRoot = renderToString(<LandingBottomTabBar />);
    mockPath = '/index';
    const atIndex = renderToString(<LandingBottomTabBar />);
    expect(atIndex).toBe(atRoot);
  });

  it('marks Home active with its indicator', () => {
    const home = homeTab(renderToString(<LandingBottomTabBar />));
    expect(home).toContain('text-bitcoin');
    expect(home).toMatch(/^<a [^>]*><span class="absolute -top-1/);
  });
});
