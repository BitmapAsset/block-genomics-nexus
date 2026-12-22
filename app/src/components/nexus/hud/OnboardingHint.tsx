'use client';

/*
 * First-visit hint above the bottom edge of the 3D world viewer.
 * Shows once per browser session (sessionStorage key 'bg_world_hint_v1'),
 * appears once telemetry is ready or after 800 ms, and leaves after 10 s
 * (300 ms fade, or instant with reduced motion) or right away on movement,
 * mode change, look-drag, or its button.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ViewMode } from '../ParcelView';
import { createLookTracker, LOOK_DRAG_PX } from './clicks';
import { controllerIgnoresKey } from './keys';
import type { WorldTelemetry } from './telemetry';
import {
  HUD_ACTION_BUTTON,
  HUD_FOCUS_RING,
  HUD_GLASS_PANEL,
  HUD_SECONDARY_BUTTON,
} from './theme';

export const HINT_STORAGE_KEY = 'bg_world_hint_v1';
export const HINT_READY_FALLBACK_MS = 800;
export const HINT_AUTO_DISMISS_MS = 10_000;
export const HINT_FADE_MS = 300;
const HINT_READY_POLL_MS = 50;

export type OnboardingHintState = 'idle' | 'visible' | 'fading' | 'dismissed';

type HintVariant = 'desktop-tour' | 'desktop-reduced-motion' | 'phone-tour';

export interface OnboardingHintProps {
  viewMode: ViewMode;
  autoTour: boolean;
  onAutoTour: (on: boolean) => void;
  onViewMode: (mode: ViewMode) => void;
  telemetry: WorldTelemetry;
  phone: boolean;
  reducedMotion: boolean;
  tourStarted: boolean;
  /** Called when the pill enters or leaves the visible/fading state. */
  onActiveChange?: (active: boolean) => void;
  /** Called if the pill held keyboard focus when it leaves, to focus the active mode button. */
  onFocusRestore?: (nextMode?: ViewMode) => void;
}

const DISMISS_KEY_CODES = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'Digit1', 'Digit2', 'Digit3',
]);
const DISMISS_KEY_FALLBACK = new Set([
  'w', 'W', 'a', 'A', 's', 'S', 'd', 'D', ' ', '1', '2', '3',
]);

const COPY: Record<HintVariant, { message: string; primaryLabel: string; secondaryLabel?: string }> = {
  'desktop-tour': {
    message: "You're on a guided flight. Press W A S D to fly it yourself.",
    primaryLabel: 'Take control',
  },
  'desktop-reduced-motion': {
    message: 'The block is ready. Press W A S D to fly.',
    primaryLabel: 'Start the tour',
  },
  'phone-tour': {
    message: 'Drag to look around. Switch to Orbit to pinch and zoom.',
    primaryLabel: 'Orbit',
    secondaryLabel: 'Pause',
  },
};

function hasSeenHint(): boolean {
  try {
    return typeof window !== 'undefined' && window.sessionStorage.getItem(HINT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function markHintSeen(): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(HINT_STORAGE_KEY, '1');
    }
  } catch {
    // Ignore blocked or unavailable sessionStorage.
  }
}

function resolveVariant(
  viewMode: ViewMode,
  autoTour: boolean,
  phone: boolean,
  reducedMotion: boolean,
  tourStarted: boolean,
): HintVariant | null {
  if (viewMode !== 'flyover') return null;
  if (phone) return autoTour ? 'phone-tour' : null;
  if (autoTour) return 'desktop-tour';
  if (reducedMotion && !tourStarted) return 'desktop-reduced-motion';
  return null;
}

const primaryBtnClass =
  `inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full px-4 text-[13px] ${HUD_ACTION_BUTTON} ${HUD_FOCUS_RING}`;
const secondaryBtnClass =
  `inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full px-4 text-[13px] ${HUD_SECONDARY_BUTTON} ${HUD_FOCUS_RING}`;

export default function OnboardingHint({
  viewMode,
  autoTour,
  onAutoTour,
  onViewMode,
  telemetry,
  phone,
  reducedMotion,
  tourStarted,
  onActiveChange,
  onFocusRestore,
}: OnboardingHintProps) {
  const variant = resolveVariant(viewMode, autoTour, phone, reducedMotion, tourStarted);

  const [state, setState] = useState<OnboardingHintState>(() => {
    if (hasSeenHint()) return 'dismissed';
    if (variant !== null && telemetry.primed) return 'visible';
    return 'idle';
  });

  const pillRef = useRef<HTMLDivElement>(null);
  const pillHadFocusRef = useRef(false);
  const prevModeRef = useRef<ViewMode>(viewMode);
  const onActiveChangeRef = useRef(onActiveChange);
  const onFocusRestoreRef = useRef(onFocusRestore);

  useEffect(() => {
    onActiveChangeRef.current = onActiveChange;
    onFocusRestoreRef.current = onFocusRestore;
  });

  const active = (state === 'visible' || state === 'fading') && variant !== null;

  // Report visibility to parent so existing bottom hints never stack with this pill.
  useEffect(() => {
    onActiveChangeRef.current?.(active);
  }, [active]);

  useEffect(() => () => {
    onActiveChangeRef.current?.(false);
  }, []);

  // Mark the session once the hint has been shown.
  useEffect(() => {
    if (state === 'visible') markHintSeen();
  }, [state]);

  const dismissNow = useCallback((nextMode?: ViewMode) => {
    markHintSeen();
    const hadFocus =
      typeof document !== 'undefined' &&
      (pillRef.current !== null
        ? pillRef.current.contains(document.activeElement)
        : pillHadFocusRef.current &&
          (!document.activeElement || document.activeElement === document.body));
    pillHadFocusRef.current = false;
    setState('dismissed');
    if (hadFocus) {
      onFocusRestoreRef.current?.(nextMode);
    }
  }, []);

  // Wait for scene readiness (telemetry.primed) or fall back after 800 ms.
  useEffect(() => {
    if (state !== 'idle' || variant === null) return;
    if (telemetry.primed) {
      setState('visible');
      return;
    }
    const pollId = window.setInterval(() => {
      if (telemetry.primed) {
        setState('visible');
      }
    }, HINT_READY_POLL_MS);
    const fallbackId = window.setTimeout(() => {
      setState('visible');
    }, HINT_READY_FALLBACK_MS);
    return () => {
      window.clearInterval(pollId);
      window.clearTimeout(fallbackId);
    };
  }, [state, variant, telemetry]);

  // Dismiss on mode change or when the active scenario ends externally.
  useLayoutEffect(() => {
    const modeChanged = prevModeRef.current !== viewMode;
    prevModeRef.current = viewMode;
    if ((state === 'visible' || state === 'fading') && (modeChanged || variant === null)) {
      dismissNow(viewMode);
    }
  }, [viewMode, variant, state, dismissNow]);

  // Auto-fade after 10 s (instant when reduced motion is on).
  useEffect(() => {
    if (state !== 'visible' || variant === null) return;
    const timer = window.setTimeout(() => {
      if (reducedMotion) {
        dismissNow();
      } else {
        setState('fading');
      }
    }, HINT_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [state, variant, reducedMotion, dismissNow]);

  // Finish the 300 ms opacity fade and unmount.
  useEffect(() => {
    if (state !== 'fading') return;
    const timer = window.setTimeout(() => {
      dismissNow();
    }, HINT_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [state, dismissNow]);

  // Immediate dismissal on W A S D, Space, 1 2 3, or a look-drag over 3 px.
  useEffect(() => {
    if ((state !== 'visible' && state !== 'fading') || variant === null) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (controllerIgnoresKey(e)) return;
      const matches = e.code
        ? DISMISS_KEY_CODES.has(e.code)
        : DISMISS_KEY_FALLBACK.has(e.key);
      if (matches) dismissNow();
    };

    const pointerTracker = createLookTracker();
    const mouseTracker = createLookTracker();

    const onPointerDown = (e: PointerEvent) => {
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      pointerTracker.press(e.clientX, e.clientY);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      pointerTracker.move(e.clientX, e.clientY);
      if (pointerTracker.farthestPx() > LOOK_DRAG_PX) dismissNow();
    };
    const onPointerUp = () => pointerTracker.release();

    const onMouseDown = (e: MouseEvent) => {
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      mouseTracker.press(e.clientX, e.clientY);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      mouseTracker.move(e.clientX, e.clientY);
      if (mouseTracker.farthestPx() > LOOK_DRAG_PX) dismissNow();
    };
    const onMouseUp = () => mouseTracker.release();

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [state, variant, dismissNow]);

  if (!active || variant === null) return null;

  const copy = COPY[variant];

  const handlePrimary = () => {
    if (variant === 'desktop-tour') {
      dismissNow('flyover');
      onAutoTour(false);
    } else if (variant === 'desktop-reduced-motion') {
      dismissNow('flyover');
      onAutoTour(true);
    } else {
      dismissNow('isometric');
      onViewMode('isometric');
    }
  };

  const handleSecondary = () => {
    dismissNow('flyover');
    onAutoTour(false);
  };

  const fadeClass = reducedMotion
    ? 'opacity-100 pointer-events-auto'
    : state === 'fading'
      ? 'opacity-0 pointer-events-none transition-opacity duration-300 motion-reduce:transition-none'
      : 'opacity-100 pointer-events-auto transition-opacity duration-300 motion-reduce:transition-none';

  return (
    <div
      ref={pillRef}
      role="region"
      aria-label="Getting started"
      data-testid="world-onboarding-hint"
      data-state={state}
      onFocus={() => { pillHadFocusRef.current = true; }}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && !pillRef.current?.contains(next)) pillHadFocusRef.current = false;
      }}
      className={`${HUD_GLASS_PANEL} ${fadeClass} absolute bottom-[calc(76px+env(safe-area-inset-bottom))] left-1/2 z-10 flex w-max max-w-[calc(100vw-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-3 rounded-full px-4 py-2 text-[13px] text-white/90 shadow-lg`}
    >
      <p aria-live="polite" className="text-center leading-snug">
        {copy.message}
      </p>
      <div className="flex items-center gap-2">
        <button type="button" onClick={handlePrimary} className={primaryBtnClass}>
          {copy.primaryLabel}
        </button>
        {copy.secondaryLabel && (
          <button type="button" onClick={handleSecondary} className={secondaryBtnClass}>
            {copy.secondaryLabel}
          </button>
        )}
      </div>
    </div>
  );
}
