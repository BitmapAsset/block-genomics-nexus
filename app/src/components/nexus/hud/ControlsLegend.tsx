'use client';

/*
 * Toggleable controls list for the 3D world viewer.
 * Lists only controls that work today (touch-only rows on phones).
 * Desktop anchors at bottom-left of the viewer (clear of the right block panel
 * and bottom-left overlays); phones mount inline at the end of the HUD's mode
 * row and open the dialog below that row.
 * Opens with the "?" button, "?" or H; closes with Escape, the button,
 * or a click outside, returning focus to the "?" button.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useWorldHotkeys } from './hotkeys';
import {
  HUD_ACTION_ACTIVE,
  HUD_FOCUS_RING,
  HUD_GLASS_PANEL,
  HUD_LIVE_DATA,
} from './theme';

export interface ControlLegendRow {
  label: string;
  detail: string;
}

export const DESKTOP_CONTROL_ROWS: readonly ControlLegendRow[] = [
  { label: 'Move', detail: 'W A S D' },
  { label: 'Look', detail: 'drag' },
  { label: 'Up / down (flying)', detail: 'Space / Ctrl' },
  { label: 'Faster', detail: 'Shift, or the speed slider' },
  { label: 'Zoom (Orbit views)', detail: 'scroll or pinch' },
  { label: 'Pick a parcel', detail: 'click or tap' },
  { label: 'Views', detail: '1 Fly, 2 Walk, 3 Orbit, T Tour on / off, ? this list' },
];

export const PHONE_CONTROL_ROWS: readonly ControlLegendRow[] = [
  { label: 'Look', detail: 'drag' },
  { label: 'Zoom (Orbit views)', detail: 'pinch' },
  { label: 'Pick a parcel', detail: 'tap' },
  { label: 'Views', detail: 'the view buttons' },
];

export interface ControlsLegendProps {
  phone: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Set false when the parent already handles the ? / H hotkey. */
  bindHotkey?: boolean;
}

export default function ControlsLegend({
  phone,
  open,
  onOpenChange,
  bindHotkey,
}: ControlsLegendProps) {
  const isControlled = open !== undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = isControlled ? open : internalOpen;

  const boxRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);
  const panelId = useId();
  const titleId = useId();

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const toggle = useCallback(() => {
    const next = !isOpen;
    setOpen(next);
    if (!next) triggerRef.current?.focus();
  }, [isOpen, setOpen]);

  const closeAndReturnFocus = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, [setOpen]);

  // When used standalone (uncontrolled), bind ? and H directly.
  const shouldBindHotkey = bindHotkey ?? !isControlled;
  useWorldHotkeys({ help: toggle }, shouldBindHotkey);

  // Restore focus to the "?" button whenever the panel closes from an open state
  // (for example, when closed via ? or H handled by a parent).
  useEffect(() => {
    if (wasOpenRef.current && !isOpen && typeof document !== 'undefined') {
      const active = document.activeElement;
      if (!active || active === document.body || boxRef.current?.contains(active)) {
        triggerRef.current?.focus();
      }
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);

  // Escape or a press outside closes the panel and returns focus to the "?" button.
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      closeAndReturnFocus();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (!boxRef.current || boxRef.current.contains(e.target as Node)) return;
      setOpen(false);
      const target = e.target as HTMLElement | null;
      const interactive = target?.closest?.('button, a, input, select, textarea, [tabindex]');
      if (!interactive) triggerRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [isOpen, closeAndReturnFocus, setOpen]);

  const rows = phone ? PHONE_CONTROL_ROWS : DESKTOP_CONTROL_ROWS;

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      data-testid="world-controls-trigger"
      aria-label="Controls (?)"
      aria-expanded={isOpen}
      aria-controls={panelId}
      onClick={toggle}
      className={`${HUD_GLASS_PANEL} ${HUD_FOCUS_RING} ${
        isOpen ? HUD_ACTION_ACTIVE : 'text-white/85 hover:text-white'
      } pointer-events-auto inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full font-mono text-[15px] font-semibold shadow-lg transition-colors duration-150 motion-reduce:transition-none`}
    >
      ?
    </button>
  );

  const panel = isOpen ? (
    <div
      id={panelId}
      role="dialog"
      aria-labelledby={titleId}
      data-testid="world-controls-legend"
      className={`${HUD_GLASS_PANEL} pointer-events-auto ${
        phone ? 'absolute left-0 top-full z-20 mt-2' : 'mb-2'
      } w-[320px] max-w-[calc(100vw-24px)] rounded-[16px] p-4 text-[13px] text-white/90 shadow-xl`}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id={titleId} className="text-[14px] font-semibold text-white">
          Controls
        </h2>
        <button
          type="button"
          onClick={closeAndReturnFocus}
          aria-label="Close controls"
          className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-white/10 text-white/75 hover:bg-white/10 hover:text-white ${HUD_FOCUS_RING}`}
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <dl className="flex flex-col gap-2">
        {rows.map((row) => (
          <div
            key={row.label}
            className="flex items-baseline justify-between gap-3 border-t border-white/10 pt-2 first:border-t-0 first:pt-0"
          >
            <dt className="shrink-0 font-medium text-white/70">{row.label}</dt>
            <dd className={`text-right font-mono text-[12px] ${HUD_LIVE_DATA}`}>
              {row.detail}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  ) : null;

  return (
    <div
      ref={boxRef}
      className={
        phone
          ? 'pointer-events-none flex shrink-0 items-center'
          : 'pointer-events-none absolute bottom-[calc(88px+env(safe-area-inset-bottom))] left-3 z-20 flex flex-col items-start'
      }
    >
      {phone ? (
        <>
          {trigger}
          {panel}
        </>
      ) : (
        <>
          {panel}
          {trigger}
        </>
      )}
    </div>
  );
}
