'use client';

/*
 * Keyboard shortcuts for the world viewer HUD:
 *   1 = Fly, 2 = Walk (desktop), 3 = Orbit / cycle Analyze views,
 *   T = Auto tour on / off, ? or H = Controls list.
 * Never handles Space or W A S D, which belong to the camera controllers.
 */

import { useEffect, useRef } from 'react';
import { controllerIgnoresKey } from './keys';

export type WorldHotkeyAction = 'fly' | 'walk' | 'orbit' | 'tour' | 'help';

export interface WorldHotkeyEvent {
  code?: string;
  key?: string;
  target: EventTarget | null;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
}

export type WorldHotkeyHandlers = Partial<Record<WorldHotkeyAction, () => void>>;

/**
 * Pure mapper from a keydown event to a world HUD action, or null when the
 * event carries modifiers, repeats, belongs to a page control, or is not bound.
 */
export function mapWorldHotkey(e: WorldHotkeyEvent): WorldHotkeyAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return null;
  const code = e.code ?? '';
  const key = e.key ?? '';
  if (controllerIgnoresKey({ code, target: e.target, defaultPrevented: e.defaultPrevented })) {
    return null;
  }
  if (key === '?') return 'help';
  if (code === 'Digit1' || (!code && key === '1')) return 'fly';
  if (code === 'Digit2' || (!code && key === '2')) return 'walk';
  if (code === 'Digit3' || (!code && key === '3')) return 'orbit';
  if (code === 'KeyT' || (!code && (key === 't' || key === 'T'))) return 'tour';
  if (code === 'KeyH' || (!code && (key === 'h' || key === 'H'))) return 'help';
  return null;
}

/**
 * Subscribes to world HUD shortcuts on window while enabled and removes the
 * listener on unmount.
 */
export function useWorldHotkeys(handlers: WorldHotkeyHandlers, enabled = true): void {
  const handlersRef = useRef<WorldHotkeyHandlers>(handlers);

  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const action = mapWorldHotkey(e);
      if (!action) return;
      const handler = handlersRef.current[action];
      if (!handler) return;
      e.preventDefault();
      handler();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
