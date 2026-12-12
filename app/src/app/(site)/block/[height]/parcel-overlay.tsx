'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ART_SIZE_PX,
  COINBASE_INDEX,
  buildParcelGrid,
  neighbour,
  parcelSummary,
  parseLayoutResponse,
  rectOf,
  rectPercent,
  snapParcelAt,
  toArtCoords,
  type ParcelDirection,
  type ParcelGrid,
} from '@/lib/parcel-grid';
import ParcelFocusCard, { ParcelsButton } from './parcel-focus-card';
import {
  DESKTOP_BOTTOM_CLEAR_PX,
  PHONE_BOTTOM_CLEAR_PX,
  PHONE_LAYOUT_BREAKPOINT_PX,
  TOP_CLEAR_PX,
  computePinScroll,
} from './parcel-scroll';

type LoadStatus = 'idle' | 'loading' | 'ready' | 'unavailable';

interface NavigatorWithConnection extends Navigator {
  readonly connection?: { readonly saveData?: boolean };
}

interface TouchGesture {
  pointerId: number;
  startX: number;
  startY: number;
  startTime: number;
  maxDistSq: number;
}

interface PendingTilt {
  target: 'hover' | 'pin';
  rx: string;
  ry: string;
}

const IDLE_TIMEOUT_MS = 2000;
const MAX_CANVAS_DPR = 1.5;
const RELEASE_MS = 180;
const RESONANCE_MS = 400;
const ANNOUNCE_DEBOUNCE_MS = 150;
const TAP_MAX_TRAVEL_PX = 8;
const TAP_MAX_TRAVEL_SQ = TAP_MAX_TRAVEL_PX * TAP_MAX_TRAVEL_PX;
const TAP_MAX_DURATION_MS = 300;
const MAX_TILT_DEG = 9;

const HOVER_LIFT_TRANSFORM =
  'translate3d(0, -5px, 18px) scale(1.10) rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg))';
const PIN_LIFT_TRANSFORM =
  'translate3d(0, -8px, 28px) scale(1.16) rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg))';
const RELEASE_TRANSFORM = 'translate3d(0, 0px, 0px) scale(1)';

const HOVER_TRANSITION =
  'transform 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms cubic-bezier(0.22, 1, 0.36, 1)';
const RELEASE_TRANSITION =
  'transform 180ms cubic-bezier(0.4, 0, 0.2, 1), opacity 180ms cubic-bezier(0.4, 0, 0.2, 1)';
const PIN_TRANSITION =
  'transform 200ms cubic-bezier(0.16, 1, 0.3, 1), opacity 200ms cubic-bezier(0.16, 1, 0.3, 1)';

const HOVER_SHADOW =
  'inset 0 0 0 1.5px #FFB84D, 0 0 0 1px #F7931A, 0 2px 0 0 #8A4A05, 0 10px 22px rgba(7, 8, 12, 0.72), 0 0 16px rgba(247, 147, 26, 0.32)';
const PIN_SHADOW =
  'inset 0 0 0 2px #FFB84D, 0 0 0 1px #F7931A, 0 3px 0 0 #8A4A05, 0 14px 28px rgba(7, 8, 12, 0.82), 0 0 22px rgba(247, 147, 26, 0.45)';

const ARROW_TO_DIR: Readonly<Record<string, ParcelDirection>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  return Boolean((navigator as NavigatorWithConnection).connection?.saveData);
}

function measureSafeAreaBottomPx(): number {
  if (typeof document === 'undefined' || !document.body || typeof window === 'undefined') return 0;
  if (typeof window.getComputedStyle !== 'function') return 0;
  const probe = document.createElement('div');
  probe.style.position = 'fixed';
  probe.style.bottom = '0';
  probe.style.left = '0';
  probe.style.width = '0';
  probe.style.height = '0';
  probe.style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  document.body.appendChild(probe);
  try {
    const px = Number.parseFloat(window.getComputedStyle(probe).paddingBottom);
    return Number.isFinite(px) && px > 0 ? px : 0;
  } finally {
    probe.remove();
  }
}

function readBottomClearPx(): number {
  if (typeof window === 'undefined') return DESKTOP_BOTTOM_CLEAR_PX;
  const width = window.innerWidth;
  if (!Number.isFinite(width) || width <= 0 || width >= PHONE_LAYOUT_BREAKPOINT_PX) {
    return DESKTOP_BOTTOM_CLEAR_PX;
  }
  return PHONE_BOTTOM_CLEAR_PX + measureSafeAreaBottomPx();
}

function escapeCssUrl(src: string): string {
  return src.replace(/["\\]/g, '\\$&');
}

function tileBackgroundStyle(grid: ParcelGrid, index: number, escapedSrc: string): CSSProperties | null {
  const r = rectOf(grid, index);
  if (!r || r.width <= 0 || r.height <= 0) return null;
  const px = grid.artSizePx;
  const bgW = (px / r.width) * 100;
  const bgH = (px / r.height) * 100;
  const posX = r.width >= px ? 0 : (r.x0 / (px - r.width)) * 100;
  const posY = r.height >= px ? 0 : (r.y0 / (px - r.height)) * 100;
  return {
    backgroundImage: `url("${escapedSrc}")`,
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${bgW}% ${bgH}%`,
    backgroundPosition: `${posX}% ${posY}%`,
    imageRendering: 'pixelated',
  };
}

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(readReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  return reduced;
}

/**
 * Interactive 2D + CSS 3D parcel layer mounted over the block artwork when the
 * feature flag is enabled. Lazy-loads `/api/v1/blocks/<height>/layout` on first
 * user intent or idle (intent-only under Save-Data), renders at most two lifted
 * parcel tiles outside the image's `overflow-hidden` box, draws an on-demand
 * 2D canvas veil + cyan reticle, and mounts the in-flow Focus Card / Finder
 * below the art. Fails completely silently on any layout error.
 */
export default function ParcelOverlay({ height, src }: { height: number; src: string }) {
  const [status, setStatus] = useState<LoadStatus>('idle');
  const [grid, setGrid] = useState<ParcelGrid | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [releasing, setReleasing] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [rovingIndex, setRovingIndex] = useState<number>(COINBASE_INDEX);
  const [kbFocused, setKbFocused] = useState<boolean>(false);
  const [finderOpen, setFinderOpen] = useState<boolean>(false);
  const [resonance, setResonance] = useState<{ index: number; seq: number } | null>(null);
  const [announcement, setAnnouncement] = useState<string>('');
  const [canvasBox, setCanvasBox] = useState<{ width: number; height: number }>({
    width: ART_SIZE_PX,
    height: ART_SIZE_PX,
  });
  const [panelSlot, setPanelSlot] = useState<Element | null>(null);

  const reducedMotion = usePrefersReducedMotion();
  const escapedSrc = useMemo(() => escapeCssUrl(src), [src]);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const worldLinkRef = useRef<HTMLAnchorElement>(null);
  const rovingBtnRef = useRef<HTMLButtonElement>(null);
  const hoverTileRef = useRef<HTMLDivElement>(null);
  const pinTileRef = useRef<HTMLDivElement>(null);

  const loadStartedRef = useRef<boolean>(false);
  const abortRef = useRef<AbortController | null>(null);
  const idleIdRef = useRef<number | null>(null);
  const hoveredRef = useRef<number | null>(null);
  const pinnedRef = useRef<number | null>(null);
  const gridRef = useRef<ParcelGrid | null>(null);
  const reducedMotionRef = useRef<boolean>(reducedMotion);
  const releaseTimerRef = useRef<number | null>(null);
  const resonanceTimerRef = useRef<number | null>(null);
  const resonanceSeqRef = useRef<number>(0);
  const tiltRafRef = useRef<number>(0);
  const pendingTiltRef = useRef<PendingTilt | null>(null);
  const touchRef = useRef<TouchGesture | null>(null);
  const activeTouchesRef = useRef<Set<number>>(new Set());
  const suppressNextClickRef = useRef<boolean>(false);
  const panelSlotRef = useRef<Element | null>(null);
  const prevPanelStateRef = useRef<{ pinned: boolean; finder: boolean }>({
    pinned: false,
    finder: false,
  });
  const finderSelectedRef = useRef<boolean>(false);

  gridRef.current = grid;
  pinnedRef.current = pinned;
  reducedMotionRef.current = reducedMotion;
  panelSlotRef.current = panelSlot;

  const cancelIdle = useCallback(() => {
    if (idleIdRef.current !== null && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(idleIdRef.current);
      idleIdRef.current = null;
    }
  }, []);

  const resetTilt = useCallback(() => {
    if (tiltRafRef.current) {
      window.cancelAnimationFrame(tiltRafRef.current);
      tiltRafRef.current = 0;
    }
    pendingTiltRef.current = null;
    hoverTileRef.current?.style.setProperty('--rx', '0deg');
    hoverTileRef.current?.style.setProperty('--ry', '0deg');
    pinTileRef.current?.style.setProperty('--rx', '0deg');
    pinTileRef.current?.style.setProperty('--ry', '0deg');
  }, []);

  const setHoveredParcel = useCallback((next: number | null) => {
    const prev = hoveredRef.current;
    if (prev === next) return;
    if (releaseTimerRef.current !== null) {
      window.clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    hoveredRef.current = next;
    setHovered(next);
    if (next === null && prev !== null && prev !== pinnedRef.current && !reducedMotionRef.current) {
      setReleasing(prev);
      releaseTimerRef.current = window.setTimeout(() => {
        releaseTimerRef.current = null;
        setReleasing(null);
      }, RELEASE_MS);
    } else {
      setReleasing(null);
    }
  }, []);

  const clearHoverNow = useCallback(() => {
    resetTilt();
    setHoveredParcel(null);
  }, [resetTilt, setHoveredParcel]);

  const triggerResonance = useCallback((index: number) => {
    if (resonanceTimerRef.current !== null) {
      window.clearTimeout(resonanceTimerRef.current);
      resonanceTimerRef.current = null;
    }
    if (reducedMotionRef.current) {
      setResonance(null);
      return;
    }
    resonanceSeqRef.current += 1;
    setResonance({ index, seq: resonanceSeqRef.current });
    resonanceTimerRef.current = window.setTimeout(() => {
      resonanceTimerRef.current = null;
      setResonance(null);
    }, RESONANCE_MS);
  }, []);

  const pinParcel = useCallback(
    (index: number) => {
      if (releaseTimerRef.current !== null) {
        window.clearTimeout(releaseTimerRef.current);
        releaseTimerRef.current = null;
      }
      setReleasing(null);
      pinnedRef.current = index;
      setPinned(index);
      setRovingIndex(index);
      triggerResonance(index);
    },
    [triggerResonance],
  );

  const unpinParcel = useCallback(() => {
    if (resonanceTimerRef.current !== null) {
      window.clearTimeout(resonanceTimerRef.current);
      resonanceTimerRef.current = null;
    }
    pinnedRef.current = null;
    setPinned(null);
    setResonance(null);
  }, []);

  const clearAll = useCallback(() => {
    resetTilt();
    if (releaseTimerRef.current !== null) {
      window.clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    hoveredRef.current = null;
    setHovered(null);
    setReleasing(null);
    setKbFocused(false);
    setFinderOpen(false);
    finderSelectedRef.current = false;
    unpinParcel();
  }, [resetTilt, unpinParcel]);

  const startLoad = useCallback(() => {
    if (loadStartedRef.current) return;
    loadStartedRef.current = true;
    cancelIdle();

    const controller = new AbortController();
    abortRef.current = controller;
    setStatus('loading');

    void (async () => {
      try {
        const res = await fetch(`/api/v1/blocks/${height}/layout`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          if (!controller.signal.aborted) setStatus('unavailable');
          return;
        }
        const json: unknown = await res.json();
        const layout = parseLayoutResponse(json);
        if (!layout) {
          if (!controller.signal.aborted) setStatus('unavailable');
          return;
        }
        const built = buildParcelGrid(layout);
        if (built.count === 0) {
          if (!controller.signal.aborted) setStatus('unavailable');
          return;
        }
        if (!controller.signal.aborted) {
          setGrid(built);
          setRovingIndex(COINBASE_INDEX);
          setStatus('ready');
        }
      } catch {
        if (!controller.signal.aborted) {
          setStatus('unavailable');
        }
      }
    })();
  }, [cancelIdle, height]);

  // Reset & schedule idle fetch (skipped under Save-Data) on mount or height change.
  useEffect(() => {
    loadStartedRef.current = false;
    setStatus('idle');
    setGrid(null);
    setHovered(null);
    hoveredRef.current = null;
    setReleasing(null);
    setPinned(null);
    pinnedRef.current = null;
    setRovingIndex(COINBASE_INDEX);
    setKbFocused(false);
    setFinderOpen(false);
    finderSelectedRef.current = false;
    setResonance(null);
    setAnnouncement('');

    if (!isSaveDataEnabled() && typeof window.requestIdleCallback === 'function') {
      idleIdRef.current = window.requestIdleCallback(
        () => {
          idleIdRef.current = null;
          startLoad();
        },
        { timeout: IDLE_TIMEOUT_MS },
      );
    }

    return () => {
      cancelIdle();
      abortRef.current?.abort();
      abortRef.current = null;
      if (releaseTimerRef.current !== null) {
        window.clearTimeout(releaseTimerRef.current);
        releaseTimerRef.current = null;
      }
      if (resonanceTimerRef.current !== null) {
        window.clearTimeout(resonanceTimerRef.current);
        resonanceTimerRef.current = null;
      }
      if (tiltRafRef.current) {
        window.cancelAnimationFrame(tiltRafRef.current);
        tiltRafRef.current = 0;
      }
    };
  }, [cancelIdle, height, startLoad]);

  // Resolve optional hero panel slot so opening the panel does not grow the hero's first row.
  const isUnavailable = status === 'unavailable';
  useEffect(() => {
    if (isUnavailable) {
      setPanelSlot(null);
      return;
    }
    const slot =
      stageRef.current?.closest('section')?.querySelector('[data-parcel-panel-slot]') ?? null;
    setPanelSlot(slot);
  }, [isUnavailable]);

  // Frame the art + panel group once per open (and after a finder jump/row pick); never on Prev/Next or clear.
  const isPinned = grid !== null && pinned !== null;
  const isFinderVisible = grid !== null && finderOpen;
  useEffect(() => {
    const prev = prevPanelStateRef.current;
    prevPanelStateRef.current = { pinned: isPinned, finder: isFinderVisible };

    const pickedFromFinder =
      finderSelectedRef.current && prev.finder && !isFinderVisible && isPinned;
    finderSelectedRef.current = false;

    const openedPin = !prev.pinned && isPinned;
    const openedFinder = !prev.finder && isFinderVisible;
    if (!openedPin && !openedFinder && !pickedFromFinder) return;

    if (typeof window === 'undefined' || typeof window.scrollTo !== 'function') return;
    const stage = stageRef.current;
    const panel = cardRef.current;
    if (!stage || !panel) return;

    const viewportHeight = window.innerHeight;
    if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return;

    const stageRect = stage.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    if (stageRect.height <= 0 || panelRect.height <= 0) return;

    const scrollY = Number.isFinite(window.scrollY) ? window.scrollY : 0;
    const artTop = stageRect.top + scrollY;
    const panelTop = panelRect.top + scrollY;
    const panelBottom = panelRect.bottom + scrollY;

    let tileTop: number | null = null;
    let tileBottom: number | null = null;
    const activeGrid = gridRef.current;
    const activePinned = pinnedRef.current;
    if (activeGrid && activePinned !== null) {
      const r = rectOf(activeGrid, activePinned);
      if (r && activeGrid.artSizePx > 0) {
        tileTop = artTop + (r.y0 / activeGrid.artSizePx) * stageRect.height;
        tileBottom = artTop + (r.y1 / activeGrid.artSizePx) * stageRect.height;
      }
    }

    const targetScrollY = computePinScroll({
      artTop,
      tileTop,
      tileBottom,
      panelTop,
      panelBottom,
      viewportHeight,
      topClear: TOP_CLEAR_PX,
      bottomClear: readBottomClearPx(),
      scrollY,
    });

    if (targetScrollY !== null) {
      window.scrollTo({
        top: targetScrollY,
        behavior: reducedMotionRef.current ? 'auto' : 'smooth',
      });
    }
  }, [isFinderVisible, isPinned]);

  // If the user tabbed onto the idle stage before the layout resolved, hand focus to the roving button.
  useEffect(() => {
    if (status === 'ready' && typeof document !== 'undefined' && document.activeElement === stageRef.current) {
      rovingBtnRef.current?.focus();
    }
  }, [status]);

  // Clear active animations if reduced motion flips on mid-session.
  useEffect(() => {
    if (!reducedMotion) return;
    resetTilt();
    setReleasing(null);
    setResonance(null);
  }, [reducedMotion, resetTilt]);

  // Track rendered stage dimensions for crisp DPR-capped canvas sizing.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || status !== 'ready') return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCanvasBox((prev) =>
          prev.width === rect.width && prev.height === rect.height
            ? prev
            : { width: rect.width, height: rect.height },
        );
      }
    };

    measure();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [status]);

  // Active parcel driving reticle and live-region telemetry.
  const activeHover = hovered !== null ? hovered : kbFocused ? rovingIndex : null;
  const activeCanvasParcel = activeHover ?? pinned;

  // Redraw 2D canvas ONLY when hovered, pinned, active parcel, grid, or box size changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !grid) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rawDpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
    const dpr = Math.min(rawDpr, MAX_CANVAS_DPR);
    const backingW = Math.max(1, Math.round(canvasBox.width * dpr));
    const backingH = Math.max(1, Math.round(canvasBox.height * dpr));
    if (canvas.width !== backingW) canvas.width = backingW;
    if (canvas.height !== backingH) canvas.height = backingH;

    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    ctx.clearRect(0, 0, backingW, backingH);

    if (pinned !== null) {
      ctx.fillStyle = 'rgba(7, 8, 12, 0.42)';
      ctx.fillRect(0, 0, backingW, backingH);
    }

    if (activeCanvasParcel !== null) {
      const r = rectOf(grid, activeCanvasParcel);
      if (r) {
        const sx = backingW / grid.artSizePx;
        const sy = backingH / grid.artSizePx;
        const x0 = r.x0 * sx;
        const y0 = r.y0 * sy;
        const x1 = r.x1 * sx;
        const y1 = r.y1 * sy;
        const cx = (x0 + x1) / 2;
        const cy = (y0 + y1) / 2;
        const gap = 3 * dpr;

        ctx.save();
        ctx.strokeStyle = 'rgba(56, 232, 255, 0.4)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        if (x0 - gap > 0) {
          ctx.moveTo(0, cy);
          ctx.lineTo(x0 - gap, cy);
        }
        if (x1 + gap < backingW) {
          ctx.moveTo(x1 + gap, cy);
          ctx.lineTo(backingW, cy);
        }
        if (y0 - gap > 0) {
          ctx.moveTo(cx, 0);
          ctx.lineTo(cx, y0 - gap);
        }
        if (y1 + gap < backingH) {
          ctx.moveTo(cx, y1 + gap);
          ctx.lineTo(cx, backingH);
        }
        ctx.stroke();

        const tick = Math.min(8 * dpr, Math.max(4 * dpr, (x1 - x0) * 0.3));
        ctx.strokeStyle = '#38E8FF';
        ctx.lineWidth = Math.max(1, 1.25 * dpr);
        ctx.beginPath();
        ctx.moveTo(x0 - gap, y0 - gap + tick);
        ctx.lineTo(x0 - gap, y0 - gap);
        ctx.lineTo(x0 - gap + tick, y0 - gap);

        ctx.moveTo(x1 + gap - tick, y0 - gap);
        ctx.lineTo(x1 + gap, y0 - gap);
        ctx.lineTo(x1 + gap, y0 - gap + tick);

        ctx.moveTo(x1 + gap, y1 + gap - tick);
        ctx.lineTo(x1 + gap, y1 + gap);
        ctx.lineTo(x1 + gap - tick, y1 + gap);

        ctx.moveTo(x0 - gap + tick, y1 + gap);
        ctx.lineTo(x0 - gap, y1 + gap);
        ctx.lineTo(x0 - gap, y1 + gap - tick);
        ctx.stroke();
        ctx.restore();
      }
    }
  }, [activeCanvasParcel, canvasBox, grid, pinned]);

  // Debounced aria-live="polite" announcements (150 ms).
  const announcedIndex = kbFocused ? rovingIndex : (pinned ?? hovered);
  useEffect(() => {
    if (!grid || announcedIndex === null) return;
    const summary = parcelSummary(grid, announcedIndex);
    if (!summary) return;
    const id = window.setTimeout(() => {
      setAnnouncement(summary);
    }, ANNOUNCE_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [announcedIndex, grid]);

  // Document-level Escape and click-outside handlers while active.
  useEffect(() => {
    if (pinned === null && !finderOpen && !kbFocused) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearAll();
      }
    };

    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target || !target.isConnected) return;
      if (stageRef.current?.contains(target)) return;
      if (cardRef.current?.contains(target)) return;
      if (panelSlotRef.current?.contains(target)) return;
      clearAll();
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', onDocClick);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('click', onDocClick);
    };
  }, [clearAll, finderOpen, kbFocused, pinned]);

  const hitTestClientPoint = useCallback((clientX: number, clientY: number) => {
    const g = gridRef.current;
    const stage = stageRef.current;
    if (!g || !stage) return null;
    const rect = stage.getBoundingClientRect();
    const pt = toArtCoords(clientX - rect.left, clientY - rect.top, rect.width, rect.height);
    if (!pt) return null;
    const index = snapParcelAt(g, pt.u, pt.v);
    return { index, u: pt.u, v: pt.v };
  }, []);

  const scheduleTilt = useCallback((g: ParcelGrid, index: number, u: number, v: number) => {
    if (reducedMotionRef.current) return;
    const r = rectOf(g, index);
    if (!r) return;
    const cx = (r.x0 + r.x1) / 2;
    const cy = (r.y0 + r.y1) / 2;
    const halfW = Math.max(r.width / 2, 7);
    const halfH = Math.max(r.height / 2, 7);
    const nx = Math.max(-1, Math.min(1, (u - cx) / halfW));
    const ny = Math.max(-1, Math.min(1, (v - cy) / halfH));
    pendingTiltRef.current = {
      target: index === pinnedRef.current ? 'pin' : 'hover',
      rx: `${(-ny * MAX_TILT_DEG).toFixed(2)}deg`,
      ry: `${(nx * MAX_TILT_DEG).toFixed(2)}deg`,
    };
    if (tiltRafRef.current) return;
    tiltRafRef.current = window.requestAnimationFrame(() => {
      tiltRafRef.current = 0;
      const pending = pendingTiltRef.current;
      pendingTiltRef.current = null;
      if (!pending || reducedMotionRef.current) return;
      const el = pending.target === 'pin' ? pinTileRef.current : hoverTileRef.current;
      if (!el) return;
      el.style.setProperty('--rx', pending.rx);
      el.style.setProperty('--ry', pending.ry);
    });
  }, []);

  const handlePointerEnter = useCallback(() => {
    startLoad();
  }, [startLoad]);

  const handleFocusIn = useCallback(() => {
    startLoad();
  }, [startLoad]);

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'touch') {
        const t = touchRef.current;
        if (t && t.pointerId === e.pointerId) {
          const dx = e.clientX - t.startX;
          const dy = e.clientY - t.startY;
          const dSq = dx * dx + dy * dy;
          if (dSq > t.maxDistSq) t.maxDistSq = dSq;
        }
        return;
      }

      if (!loadStartedRef.current) {
        startLoad();
        return;
      }

      const g = gridRef.current;
      if (!g) return;
      const hit = hitTestClientPoint(e.clientX, e.clientY);
      if (!hit || hit.index === -1) {
        resetTilt();
        setHoveredParcel(null);
        return;
      }

      const prev = hoveredRef.current;
      if (prev !== hit.index) {
        setKbFocused(false);
        setHoveredParcel(hit.index);
      }
      scheduleTilt(g, hit.index, hit.u, hit.v);
    },
    [hitTestClientPoint, resetTilt, scheduleTilt, setHoveredParcel, startLoad],
  );

  const handlePointerLeave = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'touch') return;
      resetTilt();
      setHoveredParcel(null);
    },
    [resetTilt, setHoveredParcel],
  );

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      startLoad();
      if (e.pointerType === 'touch') {
        activeTouchesRef.current.add(e.pointerId);
        if (activeTouchesRef.current.size > 1) {
          touchRef.current = null;
          return;
        }
        touchRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startTime: Date.now(),
          maxDistSq: 0,
        };
      } else {
        suppressNextClickRef.current = false;
      }
    },
    [startLoad],
  );

  const handlePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'touch') return;
      activeTouchesRef.current.delete(e.pointerId);
      const t = touchRef.current;
      touchRef.current = null;
      suppressNextClickRef.current = true;

      if (!t || t.pointerId !== e.pointerId || !gridRef.current) return;
      const dx = e.clientX - t.startX;
      const dy = e.clientY - t.startY;
      const distSq = Math.max(t.maxDistSq, dx * dx + dy * dy);
      const elapsed = Date.now() - t.startTime;
      if (distSq >= TAP_MAX_TRAVEL_SQ || elapsed >= TAP_MAX_DURATION_MS) return;

      const hit = hitTestClientPoint(e.clientX, e.clientY);
      if (!hit || hit.index === -1) {
        unpinParcel();
        return;
      }
      if (pinnedRef.current === hit.index) {
        worldLinkRef.current?.click();
        return;
      }
      setKbFocused(false);
      pinParcel(hit.index);
    },
    [hitTestClientPoint, pinParcel, unpinParcel],
  );

  const handlePointerCancel = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch') return;
    activeTouchesRef.current.delete(e.pointerId);
    if (touchRef.current?.pointerId === e.pointerId) {
      touchRef.current = null;
    }
  }, []);

  const handleStageClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      if (!gridRef.current) return;
      const hit = hitTestClientPoint(e.clientX, e.clientY);
      if (!hit || hit.index === -1) {
        unpinParcel();
        return;
      }
      setKbFocused(false);
      if (pinnedRef.current === hit.index) {
        unpinParcel();
      } else {
        pinParcel(hit.index);
      }
    },
    [hitTestClientPoint, pinParcel, unpinParcel],
  );

  const handleRovingFocus = useCallback(() => {
    setKbFocused(true);
  }, []);

  const handleRovingBlur = useCallback(() => {
    setKbFocused(false);
  }, []);

  const handleRovingKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement>) => {
      const g = gridRef.current;
      if (!g) return;

      const dir = ARROW_TO_DIR[e.key];
      if (dir) {
        e.preventDefault();
        setKbFocused(true);
        setRovingIndex((cur) => {
          const next = neighbour(g, cur, dir);
          return next >= 0 ? next : cur;
        });
        return;
      }

      if (e.key === '[') {
        e.preventDefault();
        setKbFocused(true);
        setRovingIndex((cur) => Math.max(0, cur - 1));
        return;
      }

      if (e.key === ']') {
        e.preventDefault();
        setKbFocused(true);
        setRovingIndex((cur) => Math.min(g.count - 1, cur + 1));
        return;
      }

      if (e.key === 'Home') {
        e.preventDefault();
        setKbFocused(true);
        setRovingIndex(0);
        return;
      }

      if (e.key === 'End') {
        e.preventDefault();
        setKbFocused(true);
        setRovingIndex(g.count - 1);
        return;
      }

      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setKbFocused(true);
        if (pinnedRef.current === rovingIndex) {
          unpinParcel();
        } else {
          pinParcel(rovingIndex);
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        clearAll();
      }
    },
    [clearAll, pinParcel, rovingIndex, unpinParcel],
  );

  const handleToggleFinder = useCallback(() => {
    setFinderOpen((open) => !open);
  }, []);

  const handleCloseFinder = useCallback(() => {
    setFinderOpen(false);
  }, []);

  const handleCardSelect = useCallback(
    (index: number, fromFinder = false) => {
      if (fromFinder) {
        finderSelectedRef.current = true;
      }
      setKbFocused(false);
      pinParcel(index);
    },
    [pinParcel],
  );

  // Silent fallback: once layout is unavailable, remove all overlay DOM so the static image stays untouched.
  if (status === 'unavailable') return null;

  const coinbasePct = grid ? rectPercent(grid, COINBASE_INDEX) : null;
  const rovingPct = grid ? rectPercent(grid, rovingIndex) : null;
  const rovingLabel = grid ? parcelSummary(grid, rovingIndex) || `Parcel number ${rovingIndex}` : '';

  // At most two lifted tiles: slot 1 = pinned, slot 2 = activeHover (if distinct) or releasing (if distinct & idle).
  const secondaryIndex =
    activeHover !== null && activeHover !== pinned
      ? activeHover
      : activeHover === null && releasing !== null && releasing !== pinned
        ? releasing
        : null;
  const secondaryIsReleasing = secondaryIndex !== null && activeHover === null && secondaryIndex === releasing;

  const pinnedPct = grid && pinned !== null ? rectPercent(grid, pinned) : null;
  const pinnedBg = grid && pinned !== null && !reducedMotion ? tileBackgroundStyle(grid, pinned, escapedSrc) : null;

  const secondaryPct = grid && secondaryIndex !== null ? rectPercent(grid, secondaryIndex) : null;
  const secondaryBg =
    grid && secondaryIndex !== null && !reducedMotion ? tileBackgroundStyle(grid, secondaryIndex, escapedSrc) : null;

  const resonancePct =
    grid && resonance !== null && !reducedMotion ? rectPercent(grid, resonance.index) : null;

  const panel = grid ? (
    <ParcelFocusCard
      grid={grid}
      height={height}
      pinned={pinned}
      finderOpen={finderOpen}
      reducedMotion={reducedMotion}
      inSlot={panelSlot !== null}
      containerRef={cardRef}
      worldLinkRef={worldLinkRef}
      onSelect={handleCardSelect}
      onClose={unpinParcel}
      onCloseFinder={handleCloseFinder}
    />
  ) : null;

  return (
    <>
      <div
        ref={stageRef}
        tabIndex={status !== 'ready' ? 0 : undefined}
        aria-label={status !== 'ready' ? 'Interactive block parcel map' : undefined}
        onPointerEnter={handlePointerEnter}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onFocus={handleFocusIn}
        onClick={handleStageClick}
        style={{ touchAction: 'pan-y pinch-zoom' }}
        data-testid="parcel-overlay"
        data-parcel-status={status}
        className={`absolute inset-x-0 top-0 aspect-square w-full select-none ${
          status === 'ready' ? 'cursor-pointer' : ''
        }`}
      >
        {grid && (
          <>
            <canvas
              ref={canvasRef}
              aria-hidden="true"
              data-testid="parcel-canvas"
              className="pointer-events-none absolute inset-0 h-full w-full md:rounded-[28px]"
            />

            {coinbasePct && (
              <div
                aria-hidden="true"
                data-testid="parcel-coinbase-monument"
                className="pointer-events-none absolute"
                style={{
                  left: coinbasePct.left,
                  top: coinbasePct.top,
                  width: coinbasePct.width,
                  height: coinbasePct.height,
                  outline: '1.5px solid rgba(247, 147, 26, 0.5)',
                  outlineOffset: '1px',
                  boxShadow: 'inset 0 0 0 1px rgba(255, 184, 77, 0.22)',
                }}
              />
            )}

            {/* Sibling lifted-tile layer: NOT inside overflow-hidden so Safari/WebKit keeps 3D lift crisp. */}
            <div
              aria-hidden="true"
              data-testid="parcel-tile-layer"
              className="pointer-events-none absolute inset-0"
              style={reducedMotion ? undefined : { perspective: '900px' }}
            >
              {resonancePct && resonance && (
                <div
                  key={`res-${resonance.seq}`}
                  className="pointer-events-none absolute flex items-center justify-center"
                  style={{
                    left: resonancePct.left,
                    top: resonancePct.top,
                    width: resonancePct.width,
                    height: resonancePct.height,
                  }}
                >
                  <div
                    data-testid="parcel-resonance-ring"
                    className="parcel-resonance h-full w-full min-h-[14px] min-w-[14px] shrink-0"
                    style={{
                      outline: '2px solid #FFB84D',
                      outlineOffset: '2px',
                      boxShadow: '0 0 14px rgba(247, 147, 26, 0.55)',
                    }}
                  />
                </div>
              )}

              {secondaryIndex !== null && secondaryPct && (
                <div
                  key={`hover-${secondaryIndex}`}
                  data-testid="parcel-tile-hover"
                  data-parcel-index={secondaryIndex}
                  data-parcel-state={secondaryIsReleasing ? 'releasing' : 'hover'}
                  className="pointer-events-none absolute z-10 flex items-center justify-center"
                  style={{
                    left: secondaryPct.left,
                    top: secondaryPct.top,
                    width: secondaryPct.width,
                    height: secondaryPct.height,
                  }}
                >
                  {!reducedMotion && (
                    <div
                      className="absolute inset-0 bg-[#07080C]"
                      style={{
                        opacity: secondaryIsReleasing ? 0 : 1,
                        transition: secondaryIsReleasing ? RELEASE_TRANSITION : HOVER_TRANSITION,
                      }}
                    />
                  )}
                  <div
                    ref={hoverTileRef}
                    data-testid="parcel-tile-hover-face"
                    className={`relative h-full w-full min-h-[14px] min-w-[14px] shrink-0 ${
                      !reducedMotion && !secondaryIsReleasing ? 'parcel-lift-in' : ''
                    }`}
                    style={
                      reducedMotion
                        ? {
                            outline: '2px solid #38E8FF',
                            outlineOffset: '1px',
                            transition: 'none',
                          }
                        : {
                            ...secondaryBg,
                            boxShadow: HOVER_SHADOW,
                            transform: secondaryIsReleasing ? RELEASE_TRANSFORM : HOVER_LIFT_TRANSFORM,
                            opacity: secondaryIsReleasing ? 0 : 1,
                            transition: secondaryIsReleasing ? RELEASE_TRANSITION : HOVER_TRANSITION,
                            willChange: 'transform, opacity',
                          }
                    }
                  />
                </div>
              )}

              {pinned !== null && pinnedPct && (
                <div
                  key={`pin-${pinned}`}
                  data-testid="parcel-tile-pinned"
                  data-parcel-index={pinned}
                  className="pointer-events-none absolute z-20 flex items-center justify-center"
                  style={{
                    left: pinnedPct.left,
                    top: pinnedPct.top,
                    width: pinnedPct.width,
                    height: pinnedPct.height,
                  }}
                >
                  {!reducedMotion && <div className="absolute inset-0 bg-[#07080C]" />}
                  <div
                    ref={pinTileRef}
                    data-testid="parcel-tile-pinned-face"
                    className={`relative h-full w-full min-h-[14px] min-w-[14px] shrink-0 ${
                      !reducedMotion ? 'parcel-pin-in' : ''
                    }`}
                    style={
                      reducedMotion
                        ? {
                            outline: '2px solid #FFB84D',
                            outlineOffset: '1px',
                            boxShadow: 'inset 0 0 0 1px #38E8FF',
                            transition: 'none',
                          }
                        : {
                            ...pinnedBg,
                            boxShadow: PIN_SHADOW,
                            transform: PIN_LIFT_TRANSFORM,
                            opacity: 1,
                            transition: PIN_TRANSITION,
                            willChange: 'transform, opacity',
                          }
                    }
                  />
                </div>
              )}
            </div>

            {rovingPct && (
              <button
                ref={rovingBtnRef}
                type="button"
                aria-label={rovingLabel}
                aria-pressed={pinned === rovingIndex}
                onFocus={handleRovingFocus}
                onBlur={handleRovingBlur}
                onKeyDown={handleRovingKeyDown}
                data-testid="parcel-roving-button"
                data-parcel-index={rovingIndex}
                className="pointer-events-none absolute z-10 min-h-[14px] min-w-[14px] bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38E8FF]"
                style={{
                  left: rovingPct.left,
                  top: rovingPct.top,
                  width: rovingPct.width,
                  height: rovingPct.height,
                }}
              />
            )}

            <ParcelsButton
              open={finderOpen}
              onToggle={handleToggleFinder}
              onClearHover={clearHoverNow}
            />

            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              data-testid="parcel-live-region"
              className="sr-only"
            >
              {announcement}
            </div>
          </>
        )}
      </div>

      {panel && (panelSlot ? createPortal(panel, panelSlot) : panel)}
    </>
  );
}
