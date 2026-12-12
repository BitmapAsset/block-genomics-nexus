/** @jest-environment jsdom */
/**
 * Controls legend (components/nexus/hud/ControlsLegend):
 * opens by "?" button, "?" key, and H key; closes by Escape, button, and
 * outside click with focus returning to "?"; phone shows touch-only rows;
 * no row lists an unbuilt control.
 */
import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ControlsLegend, {
  DESKTOP_CONTROL_ROWS,
  PHONE_CONTROL_ROWS,
} from '@/components/nexus/hud/ControlsLegend';

describe('ControlsLegend open, close, and focus return', () => {
  it('opens and closes by clicking the "?" button with a 44 px target', () => {
    render(<ControlsLegend phone={false} />);
    const trigger = screen.getByTestId('world-controls-trigger');

    expect(trigger.textContent).toBe('?');
    expect(trigger.className).toMatch(/min-h-\[(44|48)px\]/);
    expect(trigger.className).toMatch(/min-w-\[(44|48)px\]/);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('world-controls-legend')).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('world-controls-legend')).toBeTruthy();

    fireEvent.click(trigger);
    expect(screen.queryByTestId('world-controls-legend')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens by "?" and closes by Escape, returning focus to the "?" button', () => {
    render(<ControlsLegend phone={false} />);
    const trigger = screen.getByTestId('world-controls-trigger');

    fireEvent.keyDown(window, { key: '?', code: 'Slash', shiftKey: true });
    const panel = screen.getByTestId('world-controls-legend');
    expect(panel).toBeTruthy();

    screen.getByRole('button', { name: 'Close controls' }).focus();
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByTestId('world-controls-legend')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens by H and closes by outside click, returning focus to the "?" button', () => {
    render(<ControlsLegend phone={false} />);
    const trigger = screen.getByTestId('world-controls-trigger');

    fireEvent.keyDown(window, { key: 'h', code: 'KeyH' });
    expect(screen.getByTestId('world-controls-legend')).toBeTruthy();

    screen.getByRole('button', { name: 'Close controls' }).focus();
    fireEvent.mouseDown(document.body);

    expect(screen.queryByTestId('world-controls-legend')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('ControlsLegend rows', () => {
  it('desktop lists all working controls and nothing planned', () => {
    render(<ControlsLegend phone={false} />);
    fireEvent.click(screen.getByTestId('world-controls-trigger'));

    const panel = screen.getByTestId('world-controls-legend');
    const text = panel.textContent ?? '';

    for (const row of DESKTOP_CONTROL_ROWS) {
      expect(text).toContain(row.label);
      expect(text).toContain(row.detail);
    }

    expect(text).not.toMatch(/reset|home|gamepad|thumb pad|double-click|dbl-click|arrows|soon|focus|stick/i);
  });

  it('phone shows touch rows only and omits keyboard controls', () => {
    render(<ControlsLegend phone={true} />);
    fireEvent.click(screen.getByTestId('world-controls-trigger'));

    const panel = screen.getByTestId('world-controls-legend');
    const text = panel.textContent ?? '';

    for (const row of PHONE_CONTROL_ROWS) {
      expect(text).toContain(row.label);
      expect(text).toContain(row.detail);
    }

    expect(text).not.toContain('W A S D');
    expect(text).not.toContain('Space / Ctrl');
    expect(text).not.toContain('Shift');
    expect(text).not.toContain('1 Fly');
    expect(text).not.toContain('scroll');
    expect(text).not.toMatch(/reset|home|gamepad|thumb pad|double-click|dbl-click|arrows|soon|focus|stick/i);
  });
});
