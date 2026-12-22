/**
 * Landing header mobile fit (320–400 px): jsdom cannot measure layout, so this
 * pins the Tailwind classes the width arithmetic depends on — hiding the empty
 * local-inbox NotificationBell below sm, letting the logo shrink at text-lg
 * below sm, keeping sm (640 px) and up unchanged, and keeping the 44 x 44 menu
 * button and >= 40 px Connect button intact.
 */

import fs from 'fs';
import path from 'path';

const headerSrc = fs.readFileSync(
  path.join(__dirname, '../../src/components/landing/LandingHeader.tsx'),
  'utf8',
);

const walletSrc = fs.readFileSync(
  path.join(__dirname, '../../src/components/auth/WalletConnect.tsx'),
  'utf8',
);

function classesOf(snippet: string): string[] {
  const match = snippet.match(/className="([^"]+)"/);
  expect(match).not.toBeNull();
  return (match?.[1] ?? '').trim().split(/\s+/);
}

describe('LandingHeader mobile width budget (320–400 px)', () => {
  it('keeps the header bar padding and gap unchanged from sm up', () => {
    const bar = headerSrc.match(/<div className="mx-auto flex h-16 max-w-7xl[^"]*">/)?.[0];
    expect(bar).toBeDefined();
    expect(classesOf(bar ?? '')).toEqual(
      expect.arrayContaining(['justify-between', 'gap-2', 'px-4', 'sm:px-6', 'lg:px-8']),
    );
  });

  it('lets the logo shrink below sm at text-lg and keeps sm+ at shrink-0 text-2xl', () => {
    const logoBlock = headerSrc.match(/<Link href="\/"[^>]*>[\s\S]*?<\/Link>/)?.[0];
    expect(logoBlock).toBeDefined();
    expect(logoBlock).toContain('Block Genomics');

    const linkTag = logoBlock?.match(/<Link\b[^>]*>/)?.[0];
    expect(linkTag).toBeDefined();
    const linkClasses = classesOf(linkTag ?? '');
    expect(linkClasses).toEqual(expect.arrayContaining(['min-w-0', 'sm:shrink-0']));
    expect(linkClasses).not.toContain('shrink-0');

    const wordmarkTag = logoBlock?.match(/<span\s+className="[^"]*"/)?.[0];
    expect(wordmarkTag).toBeDefined();
    expect(classesOf(wordmarkTag ?? '')).toEqual(
      expect.arrayContaining(['truncate', 'sm:overflow-visible', 'text-lg', 'sm:text-2xl']),
    );
  });

  it('hides GlobalSearch, NotificationBell and ThemeToggle below sm in the header bar', () => {
    const rightGroup = headerSrc.match(
      /<div className="flex shrink-0 items-center[^"]*">[\s\S]*?<WalletConnect \/>[\s\S]*?<\/button>/,
    )?.[0];
    expect(rightGroup).toBeDefined();
    expect(rightGroup).toMatch(/<div className="hidden sm:block">\s*<GlobalSearch \/>\s*<\/div>/);
    expect(rightGroup).toMatch(/<div className="hidden sm:block">\s*<NotificationBell \/>\s*<\/div>/);
    expect(rightGroup).toMatch(/<div className="hidden sm:block">\s*<ThemeToggle \/>\s*<\/div>/);
  });

  it('keeps the right group at gap-1.5, the menu button 44 x 44, and Connect >= 40 px tall', () => {
    const rightGroup = headerSrc.match(
      /<div className="flex shrink-0 items-center[^"]*">[\s\S]*?<WalletConnect \/>[\s\S]*?<\/button>/,
    )?.[0];
    expect(rightGroup).toBeDefined();
    expect(classesOf(rightGroup ?? '')).toEqual(expect.arrayContaining(['shrink-0', 'gap-1.5']));

    const menuButton = rightGroup?.match(/<button[\s\S]*?<\/button>/)?.[0];
    expect(menuButton).toBeDefined();
    expect(menuButton).toContain('aria-label="Toggle menu"');
    expect(classesOf(menuButton ?? '')).toEqual(expect.arrayContaining(['xl:hidden', 'h-11', 'w-11']));

    const buttonChunks = walletSrc.split('<button').slice(1);
    const connectChunk = buttonChunks.find((chunk) =>
      chunk.includes('isConnecting ? "Connecting…" : "Connect"'),
    );
    expect(connectChunk).toBeDefined();
    expect(classesOf(connectChunk ?? '')).toEqual(
      expect.arrayContaining(['min-h-[44px]', 'px-4', 'text-sm']),
    );

    const connectedChunk = buttonChunks.find((chunk) =>
      chunk.includes('truncateAddress(walletAddress)'),
    );
    expect(connectedChunk).toBeDefined();
    expect(classesOf(connectedChunk ?? '')).toEqual(
      expect.arrayContaining(['min-h-[44px]', 'px-3.5']),
    );
  });
});
