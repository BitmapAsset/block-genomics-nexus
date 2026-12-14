/** @jest-environment jsdom */
/**
 * A browser without 3D gets a card, not a broken scene: it says so in plain words, offers the flat map as its one
 * orange action and the block page as the other, takes focus only from <body>, and is not a dialog.
 */
import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import No3dCard from '@/components/nexus/world/No3dCard';

const base = { blockHeight: 840000, onFlatMap: jest.fn() };

describe('the no-3D card', () => {
  it('names the phone on phones and the browser elsewhere', () => {
    const { unmount } = render(<No3dCard {...base} phone />);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe("This phone can't show the 3D block");
    unmount();
    render(<No3dCard {...base} phone={false} />);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe("This browser can't show the 3D block");
  });

  it('balances the title over its lines (no word alone on the second line)', () => {
    render(<No3dCard {...base} phone />);
    expect(screen.getByRole('heading', { level: 2 }).className.split(/\s+/)).toContain('text-balance');
  });

  it('is a labelled section, not a dialog', () => {
    render(<No3dCard {...base} phone />);
    const section = screen.getByTestId('world-no3d');
    const h2 = screen.getByRole('heading', { level: 2 });
    expect(section.tagName).toBe('SECTION');
    expect(section.getAttribute('aria-labelledby')).toBe(h2.id);
    expect(section.hasAttribute('role')).toBe(false);
    expect(section.hasAttribute('aria-modal')).toBe(false);
  });

  it('"Open the flat map" is the primary action, focused on mount, described by the text, and opens the map', () => {
    const onFlatMap = jest.fn();
    render(<No3dCard blockHeight={840000} phone onFlatMap={onFlatMap} />);
    const primary = screen.getByRole('button', { name: 'Open the flat map' });
    expect(primary.hasAttribute('data-primary')).toBe(true);
    expect(document.activeElement).toBe(primary);
    const text = document.getElementById(primary.getAttribute('aria-describedby') ?? '');
    expect(text?.tagName).toBe('P');
    expect(text?.textContent).toBe('The flat map shows every parcel of the block from above.');
    fireEvent.click(primary);
    expect(onFlatMap).toHaveBeenCalledTimes(1);
  });

  it('has exactly one orange action: the second is secondary', () => {
    const { container } = render(<No3dCard {...base} phone />);
    expect(container.querySelectorAll('[data-primary]').length).toBe(1);
    const back = screen.getByRole('link', { name: 'Back to the block page' });
    expect(back.hasAttribute('data-primary')).toBe(false);
    const cls = back.className.split(/\s+/);
    expect(cls).not.toContain('bg-bitcoin');
    expect(cls).not.toContain('text-bitcoin-ink');
  });

  it('"Back to the block page" links to the block', () => {
    render(<No3dCard {...base} phone />);
    expect(screen.getByRole('link', { name: 'Back to the block page' }).getAttribute('href')).toBe('/block/840000');
  });

  it('both controls are full width and at least 44 px tall', () => {
    render(<No3dCard {...base} phone />);
    for (const el of [screen.getByRole('button', { name: 'Open the flat map' }), screen.getByRole('link', { name: 'Back to the block page' })]) {
      expect(el.className).toMatch(/min-h-\[(44|48|52)px\]/);
      expect(el.className.split(/\s+/)).toContain('w-full');
    }
  });

  it('leaves focus where it is when something else holds it', () => {
    const outside = document.createElement('button');
    outside.textContent = 'outside';
    document.body.appendChild(outside);
    outside.focus();
    render(<No3dCard {...base} phone />);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('carries no emoji', () => {
    const { container } = render(<No3dCard {...base} phone />);
    expect(container.textContent ?? '').not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('when the 3D context is lost', () => {
  it('shows the lost copy, makes Reload 3D the one primary button, and keeps flat map and block link secondary', () => {
    const onRetry = jest.fn();
    const onFlatMap = jest.fn();
    const { container } = render(
      <No3dCard blockHeight={720143} phone onFlatMap={onFlatMap} reason="lost" onRetry={onRetry} />,
    );
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('The 3D view was reset by your device');
    const reload = screen.getByRole('button', { name: 'Reload 3D' });
    expect(reload.hasAttribute('data-primary')).toBe(true);
    expect(document.activeElement).toBe(reload);
    const text = document.getElementById(reload.getAttribute('aria-describedby') ?? '');
    expect(text?.tagName).toBe('P');
    expect(text?.textContent).toBe(
      'Graphics memory ran out or the browser paused the 3D view. You can reload it, or use the flat map.',
    );
    fireEvent.click(reload);
    expect(onRetry).toHaveBeenCalledTimes(1);

    const flatMap = screen.getByRole('button', { name: 'Open the flat map' });
    expect(flatMap.hasAttribute('data-primary')).toBe(false);
    expect(flatMap.className.split(/\s+/)).not.toContain('bg-bitcoin');
    fireEvent.click(flatMap);
    expect(onFlatMap).toHaveBeenCalledTimes(1);

    const back = screen.getByRole('link', { name: 'Back to the block page' });
    expect(back.getAttribute('href')).toBe('/block/720143');
    expect(back.hasAttribute('data-primary')).toBe(false);

    expect(container.querySelectorAll('[data-primary]').length).toBe(1);
    expect(Array.from(container.querySelectorAll('button, a')).map((el) => el.textContent?.trim())).toEqual([
      'Reload 3D',
      'Open the flat map',
      'Back to the block page',
    ]);
    expect(container.textContent ?? '').not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('without onRetry omits Reload 3D and promotes Open the flat map to primary', () => {
    const onFlatMap = jest.fn();
    const { container } = render(
      <No3dCard blockHeight={720143} phone onFlatMap={onFlatMap} reason="lost" />,
    );
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('The 3D view was reset by your device');
    expect(screen.queryByRole('button', { name: 'Reload 3D' })).toBeNull();
    const flatMap = screen.getByRole('button', { name: 'Open the flat map' });
    expect(flatMap.hasAttribute('data-primary')).toBe(true);
    expect(document.activeElement).toBe(flatMap);
    expect(container.querySelectorAll('[data-primary]').length).toBe(1);
    fireEvent.click(flatMap);
    expect(onFlatMap).toHaveBeenCalledTimes(1);
  });

  it('keeps unsupported copy and omits Reload 3D when reason is unsupported even if onRetry is given', () => {
    render(<No3dCard {...base} phone reason="unsupported" onRetry={jest.fn()} />);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe("This phone can't show the 3D block");
    expect(screen.queryByRole('button', { name: 'Reload 3D' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open the flat map' }).hasAttribute('data-primary')).toBe(true);
  });
});
