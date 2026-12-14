/**
 * Landing header from 640 to 1023 px: the bar held the 2xl logo, a search box
 * with no set width (the browser's default input size), the bell, the theme
 * toggle, Connect and the menu button, all shrink-0. At 640 px that was 745 px
 * wide and the menu button sat off screen. Like the site header, search (and
 * the theme toggle with it) stays in the bar from lg up and lives in the menu
 * below lg. jsdom cannot measure layout, so this pins the classes.
 */

import fs from 'fs';
import path from 'path';

const src = fs.readFileSync(path.join(__dirname, '../../src/components/landing/LandingHeader.tsx'), 'utf8');

describe('landing header between 640 and 1023 px', () => {
  it('shows search and the theme toggle in the bar only from lg', () => {
    expect(src).toMatch(/<div className="hidden lg:block">\s*<GlobalSearch \/>\s*<\/div>/);
    expect(src).toMatch(/<div className="hidden lg:block">\s*<ThemeToggle \/>\s*<\/div>/);
    expect(src).not.toMatch(/<div className="hidden sm:block">\s*<(GlobalSearch|ThemeToggle) \/>/);
  });

  it('puts search and the theme toggle in the menu below lg', () => {
    const menu = src.match(/<nav data-mobile-menu[\s\S]*?<\/nav>/)?.[0] ?? '';
    expect(menu).toMatch(/<div className="flex items-center gap-2 pb-2 lg:hidden">\s*<div className="min-w-0 flex-1">\s*<GlobalSearch \/>/);
    expect(menu).toContain('<ThemeToggle />');
  });

  it('keeps the menu button (shown below xl) at 44 x 44', () => {
    expect(src).toMatch(/className="xl:hidden flex h-11 w-11/);
  });
});
