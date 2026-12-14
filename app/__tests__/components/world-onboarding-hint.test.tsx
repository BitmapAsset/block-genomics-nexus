/** @jest-environment jsdom */
/**
 * First-visit onboarding hint (components/nexus/hud/OnboardingHint):
 * readiness and 800 ms fallback, 10 s auto-dismiss (300 ms fade or instant
 * with reduced motion), immediate dismissal on W, drag > 3 px, mode change,
 * and button click, once-per-session storage, all three copies, hiding
 * world-hints while visible, and focus return to the active mode button.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import OnboardingHint, {
  HINT_AUTO_DISMISS_MS,
  HINT_FADE_MS,
  HINT_READY_FALLBACK_MS,
  HINT_STORAGE_KEY,
  type OnboardingHintProps,
} from '@/components/nexus/hud/OnboardingHint';
import WorldHud, { type WorldHudProps } from '@/components/nexus/hud/WorldHud';
import { createTelemetry } from '@/components/nexus/hud/telemetry';

function hintProps(over: Partial<OnboardingHintProps> = {}): OnboardingHintProps {
  const telemetry = createTelemetry();
  telemetry.primed = true;
  return {
    viewMode: 'flyover',
    autoTour: true,
    onAutoTour: jest.fn(),
    onViewMode: jest.fn(),
    telemetry,
    phone: false,
    reducedMotion: false,
    tourStarted: true,
    ...over,
  };
}

function hudProps(over: Partial<WorldHudProps> = {}): WorldHudProps {
  const telemetry = createTelemetry();
  telemetry.primed = true;
  return {
    viewMode: 'flyover',
    onViewMode: jest.fn(),
    autoTour: true,
    onAutoTour: jest.fn(),
    tourKmh: 72,
    cruiseKmh: 100,
    onSpeed: jest.fn(),
    runLocked: false,
    onRunLocked: jest.fn(),
    telemetry,
    parcels: 3050,
    phone: false,
    reducedMotion: false,
    tourStarted: true,
    ...over,
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  window.sessionStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('OnboardingHint readiness and timing', () => {
  it('waits until telemetry is ready before showing', () => {
    const p = hintProps();
    p.telemetry.primed = false;
    render(<OnboardingHint {...p} />);

    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();

    p.telemetry.primed = true;
    act(() => { jest.advanceTimersByTime(100); });

    const pill = screen.getByTestId('world-onboarding-hint');
    expect(pill.getAttribute('data-state')).toBe('visible');
  });

  it('appears after 800 ms even if telemetry is not yet ready', () => {
    const p = hintProps();
    p.telemetry.primed = false;
    render(<OnboardingHint {...p} />);

    act(() => { jest.advanceTimersByTime(HINT_READY_FALLBACK_MS - 50); });
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();

    act(() => { jest.advanceTimersByTime(50); });
    expect(screen.getByTestId('world-onboarding-hint').getAttribute('data-state')).toBe('visible');
  });

  it('fades after 10 s and unmounts 300 ms later', () => {
    render(<OnboardingHint {...hintProps()} />);
    expect(screen.getByTestId('world-onboarding-hint').getAttribute('data-state')).toBe('visible');

    act(() => { jest.advanceTimersByTime(HINT_AUTO_DISMISS_MS - 1); });
    expect(screen.getByTestId('world-onboarding-hint').getAttribute('data-state')).toBe('visible');

    act(() => { jest.advanceTimersByTime(1); });
    const fading = screen.getByTestId('world-onboarding-hint');
    expect(fading.getAttribute('data-state')).toBe('fading');
    expect(fading.className).toContain('opacity-0');

    act(() => { jest.advanceTimersByTime(HINT_FADE_MS); });
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();
  });

  it('dismisses instantly at 10 s with no fade when reduced motion is enabled', () => {
    render(
      <OnboardingHint
        {...hintProps({ reducedMotion: true, tourStarted: false, autoTour: false })}
      />,
    );
    const pill = screen.getByTestId('world-onboarding-hint');
    expect(pill.className).not.toContain('transition-opacity');

    act(() => { jest.advanceTimersByTime(HINT_AUTO_DISMISS_MS); });
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();
  });
});

describe('OnboardingHint dismissal and session storage', () => {
  it('dismisses at once on W, and ignores W typed into an input', () => {
    render(<OnboardingHint {...hintProps()} />);
    const input = document.createElement('input');
    document.body.appendChild(input);

    fireEvent.keyDown(input, { code: 'KeyW', key: 'w' });
    expect(screen.getByTestId('world-onboarding-hint')).toBeTruthy();

    fireEvent.keyDown(window, { code: 'KeyW', key: 'w' });
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();
    input.remove();
  });

  it('dismisses on a drag over 3 px, but stays for 3 px or less', () => {
    render(<OnboardingHint {...hintProps()} />);

    fireEvent.mouseDown(window, { clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 103, clientY: 100 });
    fireEvent.mouseUp(window);
    expect(screen.getByTestId('world-onboarding-hint')).toBeTruthy();

    fireEvent.mouseDown(window, { clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 104, clientY: 100 });
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();
  });

  it('dismisses on mode change', () => {
    const p = hintProps();
    const { rerender } = render(<OnboardingHint {...p} />);
    expect(screen.getByTestId('world-onboarding-hint')).toBeTruthy();

    rerender(<OnboardingHint {...p} viewMode="street" />);
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();
  });

  it('dismisses on its button and fires the callback', () => {
    const p = hintProps();
    render(<OnboardingHint {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Take control' }));

    expect(p.onAutoTour).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();
  });

  it('is not shown again in the same session', () => {
    const first = render(<OnboardingHint {...hintProps()} />);
    expect(screen.getByTestId('world-onboarding-hint')).toBeTruthy();
    expect(window.sessionStorage.getItem(HINT_STORAGE_KEY)).toBe('1');
    first.unmount();

    render(<OnboardingHint {...hintProps()} />);
    act(() => { jest.advanceTimersByTime(1000); });
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();
  });

  it('tolerates blocked sessionStorage without throwing', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    render(<OnboardingHint {...hintProps()} />);
    expect(screen.getByTestId('world-onboarding-hint')).toBeTruthy();
  });
});

describe('OnboardingHint copies', () => {
  it('desktop, tour running', () => {
    render(<OnboardingHint {...hintProps({ phone: false, autoTour: true })} />);
    expect(
      screen.getByText("You're on a guided flight. Press W A S D to fly it yourself."),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeTruthy();
  });

  it('desktop, reduced motion, tour not started', () => {
    const p = hintProps({ phone: false, reducedMotion: true, tourStarted: false, autoTour: false });
    render(<OnboardingHint {...p} />);
    expect(screen.getByText('The block is ready. Press W A S D to fly.')).toBeTruthy();
    const btn = screen.getByRole('button', { name: 'Start the tour' });
    fireEvent.click(btn);
    expect(p.onAutoTour).toHaveBeenCalledWith(true);
  });

  it('phone, tour running', () => {
    const p = hintProps({ phone: true, autoTour: true });
    const first = render(<OnboardingHint {...p} />);
    expect(
      screen.getByText('Drag to look around. Switch to Orbit to pinch and zoom.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Orbit' }));
    expect(p.onViewMode).toHaveBeenCalledWith('isometric');
    first.unmount();

    window.sessionStorage.clear();
    const p2 = hintProps({ phone: true, autoTour: true });
    render(<OnboardingHint {...p2} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(p2.onAutoTour).toHaveBeenCalledWith(false);
  });
});

describe('OnboardingHint integration with WorldHud', () => {
  it('hides world-hints while visible and reveals them once dismissed', () => {
    render(
      <WorldHud {...hudProps({ reducedMotion: true, tourStarted: false, autoTour: false })} />,
    );
    expect(screen.getByTestId('world-onboarding-hint')).toBeTruthy();
    expect(screen.queryByTestId('world-hints')).toBeNull();

    fireEvent.keyDown(window, { code: 'KeyW', key: 'w' });
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();
    expect(screen.getByTestId('world-hints')).toBeTruthy();
  });

  it('moves focus to the active mode button if the pill held focus when it leaves', () => {
    render(<WorldHud {...hudProps()} />);
    const cta = screen.getByRole('button', { name: 'Take control' });
    cta.focus();
    expect(document.activeElement).toBe(cta);

    act(() => { jest.advanceTimersByTime(HINT_AUTO_DISMISS_MS); });
    act(() => { jest.advanceTimersByTime(HINT_FADE_MS); });
    expect(screen.queryByTestId('world-onboarding-hint')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fly' }));
  });
});
