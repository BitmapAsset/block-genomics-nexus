/**
 * @jest-environment jsdom
 */

/**
 * Interactive parcel overlay on `/block/<height>` (Run 2):
 * flag-off markup & zero-fetch parity, intent-gated fetch & silent 503 fallback,
 * hover lift positioning, click pin + Focus Card metres, Escape/outside clear,
 * roving keyboard navigation + debounced aria-live, touch tap-1/tap-2, reduced
 * motion, single [data-primary] invariant, and 50-row ParcelFinder jump.
 */

import { renderToStaticMarkup } from 'react-dom/server';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('qrcode.react', () => ({ QRCodeSVG: () => null }));
jest.mock('@/app/(site)/block/[height]/deed-recheck', () => ({
  __esModule: true,
  default: () => null,
}));

import BlockArt from '@/app/(site)/block/[height]/block-art';
import Hero from '@/app/(site)/block/[height]/hero';
import {
  ART_SIZE_PX,
  buildParcelGrid,
  parcelSummary,
  parseLayoutResponse,
  rectOf,
  rectPercent,
  type ParcelGrid,
} from '@/lib/parcel-grid';
import type { BlockOwnership, BlockPageData } from '@/lib/blockPageData';

const HEIGHT = 720143;
const SRC = `/api/v1/block-thumbnail/${HEIGHT}.png?v=3`;
const NOW = Date.UTC(2026, 10, 6, 12, 0, 0);

/**
 * Deterministic 60-parcel layout on a 50 × 50 grid (42 m per cell):
 * - #0 Coinbase: [0, 0, 5] -> 210 m × 210 m · 44,100 m²
 * - #1:          [5, 2, 2] -> 84 m × 84 m · 7,056 m²  (directly right of #0's centre ray)
 * - #2:          [7, 2, 2] -> 84 m × 84 m · 7,056 m²  (directly right of #1)
 * - #3:          [2, 5, 2] -> 84 m × 84 m · 7,056 m²  (directly below #0's centre ray)
 * - #4..#53:     [0..49, 8, 1] -> 42 m × 42 m · 1,764 m²
 * - #54..#59:    [0..5, 9, 1]  -> 42 m × 42 m · 1,764 m²
 */
function makeLayoutPayload(height = HEIGHT) {
  const squares: [number, number, number][] = [
    [0, 0, 5],
    [5, 2, 2],
    [7, 2, 2],
    [2, 5, 2],
  ];
  for (let x = 0; x < 50; x++) squares.push([x, 8, 1]);
  for (let x = 0; x < 6; x++) squares.push([x, 9, 1]);

  return {
    height,
    txCount: squares.length,
    gridLength: 50,
    gridWidth: 50,
    gridHeight: 50,
    sizes: squares.map((q) => q[2]),
    squares,
    source: 'live',
  };
}

const PAYLOAD = makeLayoutPayload();
const GRID: ParcelGrid = buildParcelGrid(parseLayoutResponse(PAYLOAD)!);

interface Canvas2DMock {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  setTransform: jest.Mock;
  clearRect: jest.Mock;
  fillRect: jest.Mock;
  beginPath: jest.Mock;
  moveTo: jest.Mock;
  lineTo: jest.Mock;
  stroke: jest.Mock;
  save: jest.Mock;
  restore: jest.Mock;
}

class JsdomPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;

  constructor(type: string, params: PointerEventInit = {}) {
    super(type, params);
    this.pointerId = params.pointerId ?? 1;
    this.pointerType = params.pointerType ?? 'mouse';
    this.isPrimary = params.isPrimary ?? true;
  }
}

function makeCanvasMock(): Canvas2DMock {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    setTransform: jest.fn(),
    clearRect: jest.fn(),
    fillRect: jest.fn(),
    beginPath: jest.fn(),
    moveTo: jest.fn(),
    lineTo: jest.fn(),
    stroke: jest.fn(),
    save: jest.fn(),
    restore: jest.fn(),
  };
}

function setReducedMotion(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: matches && query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }),
  });
}

function mockStageBox(
  el: HTMLElement,
  box: { left: number; top: number; width: number; height: number } = {
    left: 0,
    top: 0,
    width: ART_SIZE_PX,
    height: ART_SIZE_PX,
  },
): void {
  jest.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    right: box.left + box.width,
    bottom: box.top + box.height,
    width: box.width,
    height: box.height,
    toJSON: () => ({}),
  });
}

function clientPointForParcel(
  index: number,
  box: { left: number; top: number; width: number; height: number } = {
    left: 0,
    top: 0,
    width: ART_SIZE_PX,
    height: ART_SIZE_PX,
  },
): { clientX: number; clientY: number } {
  const r = rectOf(GRID, index)!;
  const cx = (r.x0 + r.x1) / 2;
  const cy = (r.y0 + r.y1) / 2;
  return {
    clientX: box.left + (cx / ART_SIZE_PX) * box.width,
    clientY: box.top + (cy / ART_SIZE_PX) * box.height,
  };
}

function makeHeroData(): BlockPageData {
  const ownership: BlockOwnership = {
    onChainOwner: null,
    registeredOwner: null,
    inscriptionId: null,
    inSync: false,
    indeterminate: true,
    checkPending: false,
  };
  return {
    height: HEIGHT,
    claimed: false,
    label: null,
    ownership,
    objects: [],
    objectCount: 0,
    parcels: [],
    parcelCount: 0,
    experiences: [],
    experienceCount: 0,
    chain: {
      height: HEIGHT,
      hash: HEIGHT.toString(16).padStart(64, '0'),
      timestamp: 1_642_000_000,
      txCount: PAYLOAD.txCount,
      size: 1_000_000,
      genome: '0123456789abcdef'.repeat(4),
    },
    market: null,
    degraded: false,
  } as BlockPageData;
}

const originalFetch = globalThis.fetch;
const originalEnv = process.env.NEXT_PUBLIC_PARCEL_HOVER;
const originalGetContext = HTMLCanvasElement.prototype.getContext;
const originalPointerEvent = window.PointerEvent;
const originalDevicePixelRatio = window.devicePixelRatio;
const originalInnerHeight = window.innerHeight;
const originalInnerWidth = window.innerWidth;
const originalScrollY = window.scrollY;
const originalScrollTo = window.scrollTo;
const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;

let canvasMock: Canvas2DMock;
let fetchMock: jest.Mock;

beforeAll(() => {
  if (typeof window.PointerEvent === 'undefined') {
    Object.defineProperty(window, 'PointerEvent', {
      configurable: true,
      writable: true,
      value: JsdomPointerEvent,
    });
  }
});

afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  if (originalPointerEvent === undefined) {
    delete (window as { PointerEvent?: unknown }).PointerEvent;
  } else {
    Object.defineProperty(window, 'PointerEvent', {
      configurable: true,
      writable: true,
      value: originalPointerEvent,
    });
  }
});

beforeEach(() => {
  delete process.env.NEXT_PUBLIC_PARCEL_HOVER;
  window.history.replaceState(null, '', `/block/${HEIGHT}`);
  setReducedMotion(false);
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 });
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: jest.fn() });

  canvasMock = makeCanvasMock();
  HTMLCanvasElement.prototype.getContext = jest.fn(() => canvasMock) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => PAYLOAD,
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  if (originalEnv === undefined) {
    delete process.env.NEXT_PUBLIC_PARCEL_HOVER;
  } else {
    process.env.NEXT_PUBLIC_PARCEL_HOVER = originalEnv;
  }
  window.history.replaceState(null, '', `/block/${HEIGHT}`);
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: originalDevicePixelRatio });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: originalInnerHeight });
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: originalInnerWidth });
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: originalScrollY });
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: originalScrollTo });
  globalThis.fetch = originalFetch;
  delete (window as { requestIdleCallback?: unknown }).requestIdleCallback;
  delete (window as { cancelIdleCallback?: unknown }).cancelIdleCallback;
  delete (navigator as { connection?: unknown }).connection;
});

async function mountReadyOverlay(box?: { left: number; top: number; width: number; height: number }) {
  process.env.NEXT_PUBLIC_PARCEL_HOVER = '1';
  const rendered = render(<BlockArt src={SRC} alt={`${HEIGHT}.bitmap`} height={HEIGHT} />);
  const overlay = await screen.findByTestId('parcel-overlay');
  mockStageBox(overlay, box);
  fireEvent.pointerEnter(overlay, { pointerType: 'mouse' });
  await screen.findByTestId('parcel-canvas');
  return { ...rendered, overlay };
}

async function mountReadyHero(box?: { left: number; top: number; width: number; height: number }) {
  process.env.NEXT_PUBLIC_PARCEL_HOVER = '1';
  const rendered = render(
    <Hero data={makeHeroData()} status={null} guardian={null} guardianDegraded={false} now={NOW} />,
  );
  const overlay = await screen.findByTestId('parcel-overlay');
  mockStageBox(overlay, box);
  fireEvent.pointerEnter(overlay, { pointerType: 'mouse' });
  await screen.findByTestId('parcel-canvas');
  return { ...rendered, overlay };
}

interface ScrollLayoutConfig {
  viewport: { width: number; height: number };
  art: { left?: number; top: number; size: number };
  card: { top: number; height: number };
  finder?: { top: number; height: number };
  initialScrollY?: number;
}

function mockScrollLayout(overlay: HTMLElement, config: ScrollLayoutConfig) {
  let currentScrollY = config.initialScrollY ?? 0;

  const setScrollY = (y: number) => {
    currentScrollY = y;
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      writable: true,
      value: currentScrollY,
    });
  };
  setScrollY(currentScrollY);

  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: config.viewport.width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: config.viewport.height,
  });

  const scrollToMock = jest.fn((arg?: ScrollToOptions | number, y?: number) => {
    if (typeof arg === 'number') {
      setScrollY(typeof y === 'number' ? y : currentScrollY);
    } else if (arg && typeof arg.top === 'number') {
      setScrollY(arg.top);
    }
  });
  Object.defineProperty(window, 'scrollTo', {
    configurable: true,
    writable: true,
    value: scrollToMock,
  });

  const artLeft = config.art.left ?? 0;
  const makeRect = (left: number, pageTop: number, width: number, height: number): DOMRect => {
    const top = pageTop - currentScrollY;
    return {
      x: left,
      y: top,
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      toJSON: () => ({}),
    };
  };

  jest.spyOn(overlay, 'getBoundingClientRect').mockImplementation(() =>
    makeRect(artLeft, config.art.top, config.art.size, config.art.size),
  );

  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.getAttribute('data-testid') === 'parcel-panel') {
      const hasFinder = Boolean(this.querySelector('[data-testid="parcel-finder"]'));
      const hasCard = Boolean(this.querySelector('[data-testid="parcel-focus-card"]'));
      const finderBox = config.finder ?? { top: config.card.top, height: 480 };
      if (hasFinder && hasCard) {
        return makeRect(
          artLeft,
          config.card.top,
          config.art.size,
          config.card.height + 12 + finderBox.height,
        );
      }
      if (hasFinder) {
        return makeRect(artLeft, finderBox.top, config.art.size, finderBox.height);
      }
      return makeRect(artLeft, config.card.top, config.art.size, config.card.height);
    }
    return originalGetBoundingClientRect.call(this);
  });

  return {
    scrollToMock,
    getScrollY: () => currentScrollY,
    setScrollY,
    artViewportBox: () => ({
      left: artLeft,
      top: config.art.top - currentScrollY,
      width: config.art.size,
      height: config.art.size,
    }),
    tileViewportRect: (index: number) => {
      const r = rectOf(GRID, index)!;
      const top = config.art.top + (r.y0 / GRID.artSizePx) * config.art.size - currentScrollY;
      const bottom = config.art.top + (r.y1 / GRID.artSizePx) * config.art.size - currentScrollY;
      return { top, bottom };
    },
  };
}

describe('BlockArt flag off', () => {
  it('renders identical static artwork markup with no canvas, no overlay, and no fetch', () => {
    const ssrWithHeight = renderToStaticMarkup(<BlockArt src={SRC} alt="art" height={HEIGHT} />);
    const ssrWithoutHeight = renderToStaticMarkup(<BlockArt src={SRC} alt="art" />);
    expect(ssrWithHeight).toBe(ssrWithoutHeight);

    const { container } = render(
      <BlockArt src={SRC} alt="art" height={HEIGHT}>
        <span data-testid="hero-scale-chip">2.1 km × 2.1 km · 60 parcels</span>
      </BlockArt>,
    );

    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe(SRC);
    expect(img?.getAttribute('width')).toBe('576');
    expect(img?.getAttribute('height')).toBe('576');
    expect(img?.style.imageRendering).toBe('pixelated');

    expect(container.querySelector('canvas')).toBeNull();
    expect(screen.queryByTestId('parcel-overlay')).toBeNull();
    expect(screen.queryByTestId('parcel-focus-card')).toBeNull();

    fireEvent.pointerEnter(img!);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('matches server HTML on first client render even when NEXT_PUBLIC_PARCEL_HOVER=1', () => {
    process.env.NEXT_PUBLIC_PARCEL_HOVER = '1';
    const ssr = renderToStaticMarkup(<BlockArt src={SRC} alt="art" height={HEIGHT} />);
    expect(ssr).not.toContain('parcel-overlay');
    expect(ssr).not.toContain('<canvas');
  });

  it('flag off: Hero server markup includes an empty [data-parcel-panel-slot] hidden by empty:hidden', () => {
    const ssr = renderToStaticMarkup(
      <Hero data={makeHeroData()} status={null} guardian={null} guardianDegraded={false} now={NOW} />,
    );
    const slotMatch = ssr.match(/<div[^>]*data-parcel-panel-slot[^>]*><\/div>/);
    expect(slotMatch).not.toBeNull();
    expect(slotMatch![0]).toContain('empty:hidden');
    expect(slotMatch![0]).toContain('min-[840px]:col-start-2');
    expect(ssr).not.toContain('parcel-overlay');
    // The slot's own attribute contains the words "parcel-panel"; what must be absent is the panel itself.
    expect(ssr).not.toContain('data-testid="parcel-panel"');

    const { container } = render(
      <Hero data={makeHeroData()} status={null} guardian={null} guardianDegraded={false} now={NOW} />,
    );
    const slot = container.querySelector('[data-parcel-panel-slot]');
    expect(slot).not.toBeNull();
    expect(slot!.childNodes).toHaveLength(0);
    expect(slot!.className).toContain('empty:hidden');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('ParcelOverlay loading & silent fallback', () => {
  it('fetches on first pointerenter with ?parcels=1 and stays silent on 503', async () => {
    window.history.replaceState(null, '', `/block/${HEIGHT}?parcels=1`);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({ height: HEIGHT, source: 'unavailable', error: 'Block layout unavailable' }),
    });

    const { container } = render(<BlockArt src={SRC} alt="art" height={HEIGHT} />);
    const overlay = await screen.findByTestId('parcel-overlay');
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.pointerEnter(overlay, { pointerType: 'mouse' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/blocks/${HEIGHT}/layout`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId('parcel-overlay')).toBeNull();
    });

    // Static image stays intact and nothing new is displayed.
    expect(screen.getByRole('img').getAttribute('src')).toBe(SRC);
    expect(container.querySelector('canvas')).toBeNull();
    expect(screen.queryByTestId('parcel-focus-card')).toBeNull();
    expect(screen.queryByTestId('parcel-finder-toggle')).toBeNull();
  });

  it('skips requestIdleCallback when navigator.connection.saveData is true', async () => {
    process.env.NEXT_PUBLIC_PARCEL_HOVER = '1';
    const ric = jest.fn(() => 1);
    Object.defineProperty(window, 'requestIdleCallback', { configurable: true, value: ric });
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });

    render(<BlockArt src={SRC} alt="art" height={HEIGHT} />);
    const overlay = await screen.findByTestId('parcel-overlay');

    expect(ric).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.pointerEnter(overlay, { pointerType: 'mouse' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('ParcelOverlay interactions', () => {
  it('hover lifts the right parcel with rectPercent outside overflow-hidden and shows the coinbase monument', async () => {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 3 });
    const scaledBox = { left: 20, top: 40, width: 288, height: 288 };
    const { overlay } = await mountReadyOverlay(scaledBox);

    // Canvas backing store caps DPR at 1.5 even on 3x screens.
    const canvas = screen.getByTestId('parcel-canvas') as HTMLCanvasElement;
    await waitFor(() => {
      expect(canvas.width).toBe(Math.round(scaledBox.width * 1.5));
      expect(canvas.height).toBe(Math.round(scaledBox.height * 1.5));
    });

    // Coinbase #0 monument outline sits steadily at rest.
    const monument = screen.getByTestId('parcel-coinbase-monument');
    const pct0 = rectPercent(GRID, 0)!;
    expect(monument.style.left).toBe(pct0.left);
    expect(monument.style.top).toBe(pct0.top);

    const pt1 = clientPointForParcel(1, scaledBox);
    fireEvent.pointerMove(overlay, { ...pt1, pointerType: 'mouse' });

    const hoverSlot = screen.getByTestId('parcel-tile-hover');
    const pct1 = rectPercent(GRID, 1)!;
    expect(hoverSlot.getAttribute('data-parcel-index')).toBe('1');
    expect(hoverSlot.style.left).toBe(pct1.left);
    expect(hoverSlot.style.top).toBe(pct1.top);
    expect(hoverSlot.style.width).toBe(pct1.width);
    expect(hoverSlot.style.height).toBe(pct1.height);

    const hoverFace = screen.getByTestId('parcel-tile-hover-face');
    expect(hoverFace.style.backgroundImage).toContain(SRC);
    expect(hoverFace.style.imageRendering).toBe('pixelated');
    expect(hoverFace.style.transform).toMatch(/translate3d\(0,\s*-5px,\s*18px\)\s*scale\(1\.10?\)/);

    // Lifted tile layer is NOT inside an overflow-hidden box.
    const tileLayer = screen.getByTestId('parcel-tile-layer');
    expect(tileLayer.closest('.overflow-hidden')).toBeNull();
    expect(tileLayer.style.perspective).toBe('900px');

    // Cyan reticle drawn on the 2D canvas.
    expect(canvasMock.stroke).toHaveBeenCalled();
  });

  it('click pins parcel #1, shows exact metres, one-line district count, Coinbase badge on #0, and secondary world link', async () => {
    const { overlay } = await mountReadyOverlay();
    const pt1 = clientPointForParcel(1);

    fireEvent.click(overlay, pt1);

    const card = screen.getByTestId('parcel-focus-card');
    expect(card.className).not.toContain('fixed');
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #1');
    expect(screen.getByTestId('parcel-focus-position').textContent).toBe('one of 60 in district 720,143');
    expect(screen.getByTestId('parcel-focus-metres').textContent).toBe('84 m × 84 m · 7,056 m²');
    expect(screen.queryByTestId('parcel-focus-district')).toBeNull();
    expect(screen.queryByTestId('parcel-coinbase-badge')).toBeNull();
    expect(screen.getByTestId('parcel-resonance-ring')).toBeTruthy();

    // Dim veil painted on canvas while pinned.
    expect(canvasMock.fillRect).toHaveBeenCalled();

    const worldLink = screen.getByTestId('parcel-world-link');
    expect(worldLink.textContent).toContain('Enter the block in 3D');
    expect(worldLink.getAttribute('href')).toBe(`/world/${HEIGHT}`);
    expect(worldLink.getAttribute('href')).not.toContain('parcel=');
    expect(worldLink.hasAttribute('data-primary')).toBe(false);

    // Prev moves to Coinbase #0 and shows the Coinbase badge without zero-based counting.
    fireEvent.click(screen.getByTestId('parcel-prev'));
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #0');
    expect(screen.getByTestId('parcel-focus-position').textContent).toBe('one of 60 in district 720,143');
    expect(screen.getByTestId('parcel-coinbase-badge').textContent).toBe('Coinbase');
    expect(screen.getByTestId('parcel-focus-metres').textContent).toBe('210 m × 210 m · 44,100 m²');
    expect((screen.getByTestId('parcel-prev') as HTMLButtonElement).disabled).toBe(true);
  });

  it('Escape and outside click clear the pin and close the focus card', async () => {
    const { overlay } = await mountReadyOverlay();
    const pt1 = clientPointForParcel(1);

    fireEvent.click(overlay, pt1);
    expect(screen.getByTestId('parcel-focus-card')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('parcel-focus-card')).toBeNull();
    expect(screen.queryByTestId('parcel-tile-pinned')).toBeNull();

    fireEvent.click(overlay, pt1);
    expect(screen.getByTestId('parcel-focus-card')).toBeTruthy();

    fireEvent.click(document.body);
    expect(screen.queryByTestId('parcel-focus-card')).toBeNull();
  });

  it('arrow keys move via neighbour() and the aria-live region announces after 150 ms debounce', async () => {
    await mountReadyOverlay();
    jest.useFakeTimers();

    const roving = screen.getByTestId('parcel-roving-button');
    const live = screen.getByTestId('parcel-live-region');
    expect(roving.getAttribute('data-parcel-index')).toBe('0');

    fireEvent.keyDown(roving, { key: 'ArrowRight' });
    expect(roving.getAttribute('data-parcel-index')).toBe('1');

    act(() => {
      jest.advanceTimersByTime(100);
    });
    expect(live.textContent).toBe('');

    act(() => {
      jest.advanceTimersByTime(60);
    });
    expect(live.textContent).toBe(parcelSummary(GRID, 1));
    expect(live.textContent).toBe('Parcel number 1, 84 by 84 metres, one of 60');

    // End, Home, ] and Enter
    fireEvent.keyDown(roving, { key: 'End' });
    expect(roving.getAttribute('data-parcel-index')).toBe('59');
    fireEvent.keyDown(roving, { key: 'Home' });
    expect(roving.getAttribute('data-parcel-index')).toBe('0');
    fireEvent.keyDown(roving, { key: ']' });
    expect(roving.getAttribute('data-parcel-index')).toBe('1');
    fireEvent.keyDown(roving, { key: 'Enter' });
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #1');
  });

  it('touch tap 1 pins, drag does not tap, and tap 2 on the pinned parcel follows the card link', async () => {
    const { overlay } = await mountReadyOverlay();
    expect(overlay.style.touchAction).toBe('pan-y pinch-zoom');

    const pt1 = clientPointForParcel(1);

    // Drag >= 8 px should NOT pin (scroll stays smooth).
    fireEvent.pointerDown(overlay, { ...pt1, pointerId: 1, pointerType: 'touch' });
    fireEvent.pointerMove(overlay, { clientX: pt1.clientX, clientY: pt1.clientY + 14, pointerId: 1, pointerType: 'touch' });
    fireEvent.pointerUp(overlay, { clientX: pt1.clientX, clientY: pt1.clientY + 14, pointerId: 1, pointerType: 'touch' });
    expect(screen.queryByTestId('parcel-focus-card')).toBeNull();

    // Tap 1 pins parcel #1 and opens the focus card.
    fireEvent.pointerDown(overlay, { ...pt1, pointerId: 2, pointerType: 'touch' });
    fireEvent.pointerUp(overlay, { ...pt1, pointerId: 2, pointerType: 'touch' });
    expect(screen.getByTestId('parcel-focus-card')).toBeTruthy();
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #1');

    // Tap 2 on the same pinned parcel follows the card's /world/<height> link.
    const worldLink = screen.getByTestId('parcel-world-link');
    const onLinkClick = jest.fn((e: Event) => e.preventDefault());
    worldLink.addEventListener('click', onLinkClick);

    fireEvent.pointerDown(overlay, { ...pt1, pointerId: 3, pointerType: 'touch' });
    fireEvent.pointerUp(overlay, { ...pt1, pointerId: 3, pointerType: 'touch' });
    expect(onLinkClick).toHaveBeenCalledTimes(1);
  });

  it('reduced motion renders flat outlines with no transform, no perspective, and no resonance ring', async () => {
    setReducedMotion(true);
    const { overlay } = await mountReadyOverlay();
    const pt1 = clientPointForParcel(1);
    const pt2 = clientPointForParcel(2);

    fireEvent.click(overlay, pt1);
    fireEvent.pointerMove(overlay, { ...pt2, pointerType: 'mouse' });

    const tileLayer = screen.getByTestId('parcel-tile-layer');
    expect(tileLayer.style.perspective).toBe('');
    expect(screen.queryByTestId('parcel-resonance-ring')).toBeNull();

    const pinnedFace = screen.getByTestId('parcel-tile-pinned-face');
    const hoverFace = screen.getByTestId('parcel-tile-hover-face');
    expect(pinnedFace.style.transform).toBe('');
    expect(hoverFace.style.transform).toBe('');
  });

  it('keeps strictly one [data-primary] in Hero even with the focus card open', async () => {
    process.env.NEXT_PUBLIC_PARCEL_HOVER = '1';
    const { container } = render(
      <Hero data={makeHeroData()} status={null} guardian={null} guardianDegraded={false} now={NOW} />,
    );

    const overlay = await screen.findByTestId('parcel-overlay');
    mockStageBox(overlay);
    fireEvent.pointerEnter(overlay, { pointerType: 'mouse' });
    await screen.findByTestId('parcel-canvas');

    fireEvent.click(overlay, clientPointForParcel(1));
    expect(screen.getByTestId('parcel-focus-card')).toBeTruthy();

    const primaries = container.querySelectorAll('[data-primary]');
    expect(primaries).toHaveLength(1);
    expect(primaries[0].textContent).toContain('Enter the block');
  });

  it('the Parcels finder paginates 50 rows, jumps to an index, and offers Coinbase #0', async () => {
    await mountReadyOverlay();

    fireEvent.click(screen.getByTestId('parcel-finder-toggle'));
    expect(screen.getByTestId('parcel-finder')).toBeTruthy();
    expect(screen.getByTestId('parcel-finder-list').querySelectorAll('li')).toHaveLength(50);
    expect(screen.getByTestId('parcel-finder-page').textContent).toBe('Page 1 of 2');

    fireEvent.click(screen.getByTestId('parcel-finder-next-page'));
    expect(screen.getByTestId('parcel-finder-list').querySelectorAll('li')).toHaveLength(10);
    expect(screen.getByTestId('parcel-finder-page').textContent).toBe('Page 2 of 2');

    fireEvent.change(screen.getByTestId('parcel-jump-input'), { target: { value: '55' } });
    fireEvent.click(screen.getByTestId('parcel-jump-submit'));

    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #55');
    expect(screen.getByTestId('parcel-focus-position').textContent).toBe('one of 60 in district 720,143');
    expect(screen.queryByTestId('parcel-finder')).toBeNull();

    // Reopen finder and jump via "Coinbase #0".
    fireEvent.click(screen.getByTestId('parcel-finder-toggle'));
    fireEvent.click(screen.getByTestId('parcel-finder-coinbase'));
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #0');
    expect(screen.getByTestId('parcel-coinbase-badge').textContent).toBe('Coinbase');
  });
});

describe('ParcelOverlay hero slot portal & computed scroll', () => {
  it('portals the panel into [data-parcel-panel-slot] when present and renders in place without a slot', async () => {
    const heroRun = await mountReadyHero();
    const slot = heroRun.container.querySelector('[data-parcel-panel-slot]')!;
    const artCell = heroRun.container.querySelector('[data-testid="hero-art"]')!;

    expect(slot.childNodes).toHaveLength(0);

    fireEvent.click(heroRun.overlay, clientPointForParcel(1));
    const portalledPanel = screen.getByTestId('parcel-panel');
    expect(slot.contains(portalledPanel)).toBe(true);
    expect(artCell.contains(portalledPanel)).toBe(false);
    expect(heroRun.overlay.parentElement!.contains(portalledPanel)).toBe(false);

    // Finder also portals into the slot, never into BlockArt's wrapper.
    fireEvent.click(screen.getByTestId('parcel-finder-toggle'));
    expect(slot.contains(screen.getByTestId('parcel-finder'))).toBe(true);
    expect(artCell.contains(screen.getByTestId('parcel-finder'))).toBe(false);

    // Closing empties the slot again so empty:hidden collapses the row.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('parcel-panel')).toBeNull();
    expect(slot.childNodes).toHaveLength(0);

    heroRun.unmount();

    // Without a slot (BlockArt rendered standalone), the panel falls back to rendering in place.
    const standalone = await mountReadyOverlay();
    fireEvent.click(standalone.overlay, clientPointForParcel(1));
    const inPlacePanel = screen.getByTestId('parcel-panel');
    expect(standalone.overlay.parentElement!.contains(inPlacePanel)).toBe(true);
  });

  it('portalled panel ignores clicks inside the panel while Escape and outside click still clear', async () => {
    const { container, overlay } = await mountReadyHero();
    const slot = container.querySelector('[data-parcel-panel-slot]')!;

    fireEvent.click(overlay, clientPointForParcel(1));
    expect(slot.contains(screen.getByTestId('parcel-panel'))).toBe(true);

    // Clicking inside the portalled panel (card body or Prev/Next) must not clear.
    fireEvent.click(screen.getByTestId('parcel-focus-card'));
    expect(screen.getByTestId('parcel-focus-card')).toBeTruthy();

    fireEvent.click(screen.getByTestId('parcel-next'));
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #2');

    // Outside click clears the pin and empties the slot.
    fireEvent.click(screen.getByTestId('hero-identity'));
    expect(screen.queryByTestId('parcel-focus-card')).toBeNull();
    expect(slot.childNodes).toHaveLength(0);

    // Escape clears a portalled pin as well.
    fireEvent.click(overlay, clientPointForParcel(1));
    expect(screen.getByTestId('parcel-focus-card')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('parcel-focus-card')).toBeNull();
    expect(slot.childNodes).toHaveLength(0);
  });

  it('desktop 1280x900 pin uses 16 px bottom clearance via window.scrollTo, skips Prev/Next when inside, and skips clear', async () => {
    const { overlay } = await mountReadyHero();
    const layout = mockScrollLayout(overlay, {
      viewport: { width: 1280, height: 900 },
      art: { top: 182, size: 576 },
      card: { top: 770, height: 190 },
      initialScrollY: 0,
    });

    fireEvent.click(overlay, clientPointForParcel(1, layout.artViewportBox()));
    expect(layout.scrollToMock).toHaveBeenCalledTimes(1);
    expect(layout.scrollToMock).toHaveBeenCalledWith({ top: 76, behavior: 'smooth' });
    expect(layout.artViewportBox().top).toBe(106);

    const panel = screen.getByTestId('parcel-panel');
    expect(panel.style.scrollMarginTop).toBe('');
    expect(panel.style.scrollMarginBottom).toBe('');

    // Prev and Next while the group is inside the window do not scroll again.
    fireEvent.click(screen.getByTestId('parcel-next'));
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #2');
    fireEvent.click(screen.getByTestId('parcel-prev'));
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #1');
    expect(layout.scrollToMock).toHaveBeenCalledTimes(1);

    // Clearing the pin does not scroll.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('parcel-focus-card')).toBeNull();
    expect(layout.scrollToMock).toHaveBeenCalledTimes(1);
  });

  it('does not call window.scrollTo when the art + panel group is already inside the clear window', async () => {
    const { overlay } = await mountReadyHero();
    const layout = mockScrollLayout(overlay, {
      viewport: { width: 1280, height: 1000 },
      art: { top: 120, size: 576 },
      card: { top: 708, height: 190 },
      initialScrollY: 0,
    });

    fireEvent.click(overlay, clientPointForParcel(1, layout.artViewportBox()));
    expect(screen.getByTestId('parcel-focus-card')).toBeTruthy();
    expect(layout.scrollToMock).not.toHaveBeenCalled();
  });

  it('applies 152 px phone bottom clearance below 840 px and 16 px at 840 px and wider', async () => {
    const phoneRun = await mountReadyHero();
    const phoneLayout = mockScrollLayout(phoneRun.overlay, {
      viewport: { width: 360, height: 800 },
      art: { top: 520, size: 360 },
      card: { top: 892, height: 180 },
      initialScrollY: 400,
    });

    fireEvent.click(phoneRun.overlay, clientPointForParcel(1, phoneLayout.artViewportBox()));
    expect(phoneLayout.scrollToMock).toHaveBeenCalledTimes(1);
    expect(phoneLayout.scrollToMock).toHaveBeenCalledWith({ top: 424, behavior: 'smooth' });
    expect(phoneLayout.artViewportBox().top).toBeGreaterThanOrEqual(80);
    expect(1072 - phoneLayout.getScrollY()).toBeLessThanOrEqual(800 - 152);
    phoneRun.unmount();
    jest.restoreAllMocks();

    const wideRun = await mountReadyHero();
    const wideLayout = mockScrollLayout(wideRun.overlay, {
      viewport: { width: 840, height: 900 },
      art: { top: 182, size: 576 },
      card: { top: 770, height: 190 },
      initialScrollY: 0,
    });

    fireEvent.click(wideRun.overlay, clientPointForParcel(1, wideLayout.artViewportBox()));
    expect(wideLayout.scrollToMock).toHaveBeenCalledTimes(1);
    expect(wideLayout.scrollToMock).toHaveBeenCalledWith({ top: 76, behavior: 'smooth' });
  });

  it('uses behavior auto under reduced motion for both pin and finder open', async () => {
    setReducedMotion(true);
    const { overlay } = await mountReadyHero();
    const layout = mockScrollLayout(overlay, {
      viewport: { width: 360, height: 800 },
      art: { top: 520, size: 360 },
      card: { top: 892, height: 180 },
      finder: { top: 892, height: 420 },
      initialScrollY: 400,
    });

    fireEvent.click(overlay, clientPointForParcel(1, layout.artViewportBox()));
    expect(layout.scrollToMock).toHaveBeenCalledTimes(1);
    expect(layout.scrollToMock).toHaveBeenCalledWith({ top: 424, behavior: 'auto' });

    // Close, then open finder off-screen: scrolls once with behavior 'auto'.
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('parcel-finder-toggle'));
    expect(screen.getByTestId('parcel-finder')).toBeTruthy();
    expect(layout.scrollToMock).toHaveBeenCalledTimes(2);
    expect(layout.scrollToMock).toHaveBeenLastCalledWith({ top: 664, behavior: 'auto' });
  });

  it('finder jump and row click close the finder and scroll so the newly pinned tile rect is inside the window', async () => {
    const { overlay } = await mountReadyHero();
    const layout = mockScrollLayout(overlay, {
      viewport: { width: 1280, height: 900 },
      art: { top: 182, size: 576 },
      card: { top: 770, height: 190 },
      finder: { top: 770, height: 510 },
      initialScrollY: 0,
    });

    // Open finder: scrolls down so the art and parcel #0 tile move above the screen.
    fireEvent.click(screen.getByTestId('parcel-finder-toggle'));
    expect(screen.getByTestId('parcel-finder')).toBeTruthy();
    expect(layout.scrollToMock).toHaveBeenCalledTimes(1);
    expect(layout.scrollToMock).toHaveBeenLastCalledWith({ top: 396, behavior: 'smooth' });
    expect(layout.tileViewportRect(0).top).toBeLessThan(0);

    // Jump to parcel #0: finder closes and window scrolls back up so parcel #0's tile is inside [80, 884].
    fireEvent.change(screen.getByTestId('parcel-jump-input'), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('parcel-jump-submit'));
    expect(screen.queryByTestId('parcel-finder')).toBeNull();
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #0');
    expect(layout.scrollToMock).toHaveBeenCalledTimes(2);
    expect(layout.scrollToMock).toHaveBeenLastCalledWith({ top: 102, behavior: 'smooth' });

    const tile0After = layout.tileViewportRect(0);
    expect(tile0After.top).toBeGreaterThanOrEqual(80);
    expect(tile0After.bottom).toBeLessThanOrEqual(900 - 16);

    // Reopen finder while already pinned, scroll down to browse rows, then pick row #3: still scrolls back up.
    fireEvent.click(screen.getByTestId('parcel-finder-toggle'));
    layout.scrollToMock.mockClear();
    layout.setScrollY(500);
    expect(layout.tileViewportRect(3).top).toBeLessThan(0);

    const row3 = screen
      .getByTestId('parcel-finder-list')
      .querySelector('button[data-parcel-index="3"]') as HTMLButtonElement;
    fireEvent.click(row3);

    expect(screen.queryByTestId('parcel-finder')).toBeNull();
    expect(screen.getByTestId('parcel-focus-title').textContent).toBe('Parcel #3');
    expect(layout.scrollToMock).toHaveBeenCalledTimes(1);
    expect(layout.scrollToMock).toHaveBeenCalledWith({ top: 102, behavior: 'smooth' });

    const tile3After = layout.tileViewportRect(3);
    expect(tile3After.top).toBeGreaterThanOrEqual(80);
    expect(tile3After.bottom).toBeLessThanOrEqual(900 - 16);
  });
});
