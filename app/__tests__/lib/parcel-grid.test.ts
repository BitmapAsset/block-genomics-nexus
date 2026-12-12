/**
 * lib/parcel-grid: strict /layout payload parsing, drawRects 576 px parity,
 * O(1) hit-testing + 14 px gap snapping, directional neighbour navigation,
 * world-scale metre parity, and en-US summaries.
 */

jest.mock('@/lib/block-summary', () => ({
  getBlockSummary: jest.fn(),
}));

import {
  drawRects,
  estimatedSquareSize,
  layoutBlock,
  layoutFromSizes,
  type BlockLayout,
} from '@/lib/bitmap-layout';
import {
  BLOCK_EDGE_M as WORLD_BLOCK_EDGE_M,
  gridOf,
  layoutOf,
  parcelDimensionsFrom,
  parcelRectsFrom,
} from '@/lib/world-scale';
import {
  ART_SIZE_PX,
  BLOCK_EDGE_M,
  COINBASE_INDEX,
  COINBASE_LABEL,
  DEFAULT_SNAP_PX,
  MAX_GRID_CELLS,
  MAX_PARCELS,
  buildParcelGrid,
  isCoinbaseParcel,
  neighbour,
  parcelAt,
  parcelMetres,
  parcelSizeCells,
  parcelSummary,
  parseLayoutResponse,
  rectOf,
  rectPercent,
  snapParcelAt,
  toArtCoords,
  type ParcelDirection,
  type ParcelGrid,
  type ParcelLayout,
} from '@/lib/parcel-grid';

/** Deterministic PRNG (LCG), matching bitmap-layout-conformance.test.ts. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** Adapt a `BlockLayout` into the exact JSON payload of `GET /api/v1/blocks/<h>/layout`. */
function toApiPayload(layout: BlockLayout, height = 720143) {
  return {
    height,
    txCount: layout.squares.length,
    gridLength: layout.gridLength,
    gridWidth: layout.width,
    gridHeight: layout.height,
    sizes: layout.sizes,
    squares: layout.squares.map((q) => [q.x, q.y, q.size]),
    source: 'live',
  };
}

/** Generate a realistic multi-size block layout using `bitmap-layout.ts`. */
function generateBlockLayout(count: number, seed = 720143): BlockLayout {
  const rnd = lcg(seed);
  const sizes: number[] = new Array(count);
  sizes[0] = 5; // coinbase
  for (let i = 1; i < count; i++) {
    sizes[i] = estimatedSquareSize(rnd());
  }
  return layoutFromSizes(sizes);
}

/** Build a `ParcelGrid` from a `BlockLayout` via the full API parser path. */
function gridFromBlockLayout(layout: BlockLayout, height = 720143): ParcelGrid {
  const parsed = parseLayoutResponse(toApiPayload(layout, height));
  if (!parsed) throw new Error('Expected valid API payload');
  return buildParcelGrid(parsed);
}

/** Brute-force reference nearest parcel within `maxPx` for verifying `snapParcelAt`. */
function bruteForceNearest(grid: ParcelGrid, u: number, v: number, maxPx: number): number {
  const maxSq = maxPx * maxPx;
  let best = -1;
  let bestSq = maxSq;
  for (let i = 0; i < grid.count; i++) {
    const r = rectOf(grid, i)!;
    const dx = u < r.x0 ? r.x0 - u : u > r.x1 ? u - r.x1 : 0;
    const dy = v < r.y0 ? r.y0 - v : v > r.y1 ? v - r.y1 : 0;
    const d = dx * dx + dy * dy;
    if (d < bestSq || (d === bestSq && (best === -1 || i < best))) {
      bestSq = d;
      best = i;
    }
  }
  return best;
}

const ALL_DIRS: readonly ParcelDirection[] = ['up', 'down', 'left', 'right'];
const LAYOUT_6K = generateBlockLayout(6000, 720143);
const GRID_6K = gridFromBlockLayout(LAYOUT_6K, 720143);

describe('constants & coinbase helpers', () => {
  it('exports canonical art, scale, snap, and coinbase constants', () => {
    expect(ART_SIZE_PX).toBe(576);
    expect(BLOCK_EDGE_M).toBe(WORLD_BLOCK_EDGE_M);
    expect(MAX_PARCELS).toBe(20_000);
    expect(DEFAULT_SNAP_PX).toBe(14);
    expect(COINBASE_INDEX).toBe(0);
    expect(COINBASE_LABEL).toBe('Coinbase');
  });

  it('identifies only index 0 as the coinbase parcel', () => {
    expect(isCoinbaseParcel(0)).toBe(true);
    expect(isCoinbaseParcel(1)).toBe(false);
    expect(isCoinbaseParcel(-1)).toBe(false);
    expect(isCoinbaseParcel(Number.NaN)).toBe(false);
  });
});

describe('parseLayoutResponse', () => {
  const validSmall = toApiPayload(layoutFromSizes([5, 2]), 78319);

  it('accepts a valid /layout API response and adapts tuple squares with tx indices', () => {
    const parsed = parseLayoutResponse(validSmall);
    expect(parsed).toEqual({
      height: 78319,
      txCount: 2,
      gridLength: 6,
      gridWidth: 5,
      gridHeight: 7,
      sizes: [5, 2],
      squares: [
        { index: 0, x: 0, y: 0, size: 5 },
        { index: 1, x: 0, y: 5, size: 2 },
      ],
      source: 'live',
    });
  });

  it('accepts genesis block height 0 and minimal payloads without optional metadata', () => {
    const parsed = parseLayoutResponse({
      height: 0,
      gridWidth: 5,
      gridHeight: 5,
      squares: [[0, 0, 5]],
    });
    expect(parsed).toEqual({
      height: 0,
      txCount: 1,
      gridLength: 5,
      gridWidth: 5,
      gridHeight: 5,
      sizes: [5],
      squares: [{ index: 0, x: 0, y: 0, size: 5 }],
      source: 'live',
    });
  });

  it('accepts up to MAX_PARCELS (20,000) parcels and rejects MAX_PARCELS + 1', () => {
    const cols = 200;
    const rows = 100;
    const maxSquares = Array.from({ length: MAX_PARCELS }, (_, i) => [
      i % cols,
      Math.floor(i / cols),
      1,
    ]);
    const ok = parseLayoutResponse({
      height: 900000,
      gridWidth: cols,
      gridHeight: rows,
      squares: maxSquares,
    });
    expect(ok).not.toBeNull();
    expect(ok!.squares).toHaveLength(MAX_PARCELS);

    const tooMany = parseLayoutResponse({
      height: 900000,
      gridWidth: cols,
      gridHeight: rows + 1,
      squares: [...maxSquares, [0, rows, 1]],
    });
    expect(tooMany).toBeNull();
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['primitive number', 42],
    ['primitive string', 'layout'],
    ['top-level array', []],
    ['empty object', {}],
    ['503 unavailable payload', { height: 612888, source: 'unavailable', error: 'Block layout unavailable' }],
    ['non-array squares (object)', { ...validSmall, squares: { 0: [0, 0, 5] } }],
    ['non-array squares (string)', { ...validSmall, squares: '[[0,0,5]]' }],
    ['empty squares array', { ...validSmall, squares: [], txCount: 0, sizes: [] }],
    ['object entry instead of tuple', { height: 1, gridWidth: 5, gridHeight: 5, squares: [{ x: 0, y: 0, size: 5 }] }],
    ['short tuple', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[0, 0]] }],
    ['extra tuple element', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[0, 0, 5, 1]] }],
    ['sparse squares array', { height: 1, gridWidth: 5, gridHeight: 5, squares: new Array(2) }],
    ['negative height', { ...validSmall, height: -1 }],
    ['NaN height', { ...validSmall, height: Number.NaN }],
    ['Infinity height', { ...validSmall, height: Number.POSITIVE_INFINITY }],
    ['fractional height', { ...validSmall, height: 1.5 }],
    ['zero gridWidth', { height: 1, gridWidth: 0, gridHeight: 5, squares: [[0, 0, 1]] }],
    ['negative gridHeight', { height: 1, gridWidth: 5, gridHeight: -5, squares: [[0, 0, 1]] }],
    ['NaN gridWidth', { height: 1, gridWidth: Number.NaN, gridHeight: 5, squares: [[0, 0, 1]] }],
    ['excessive grid cell product', { height: 1, gridWidth: 5000, gridHeight: Math.ceil(MAX_GRID_CELLS / 5000) + 1, squares: [[0, 0, 1]] }],
    ['negative x', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[-1, 0, 1]] }],
    ['negative y', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[0, -1, 1]] }],
    ['zero size', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[0, 0, 0]] }],
    ['negative size', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[0, 0, -2]] }],
    ['NaN coordinate', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[Number.NaN, 0, 1]] }],
    ['Infinity size', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[0, 0, Number.POSITIVE_INFINITY]] }],
    ['fractional coordinate', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[0.5, 0, 1]] }],
    ['string coordinate', { height: 1, gridWidth: 5, gridHeight: 5, squares: [['0', 0, 1]] }],
    ['square overflows gridWidth', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[3, 0, 3]] }],
    ['square starts at gridWidth', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[5, 0, 1]] }],
    ['square overflows gridHeight', { height: 1, gridWidth: 5, gridHeight: 5, squares: [[0, 4, 2]] }],
    ['txCount mismatch', { ...validSmall, txCount: 99 }],
    ['non-array sizes', { ...validSmall, sizes: 'bad' }],
    ['sizes length mismatch', { ...validSmall, sizes: [5] }],
    ['sizes value mismatch', { ...validSmall, sizes: [5, 3] }],
    ['zero gridLength', { ...validSmall, gridLength: 0 }],
    ['unavailable source', { ...validSmall, source: 'unavailable' }],
    ['empty source string', { ...validSmall, source: '' }],
  ])('rejects malformed input: %s', (_label, input) => {
    expect(parseLayoutResponse(input)).toBeNull();
  });
});

describe('drawRects parity & rectPercent', () => {
  it('matches drawRects on a single-parcel block (fills 0..576)', () => {
    const layout = layoutFromSizes([5]);
    const grid = gridFromBlockLayout(layout, 1);
    expect(rectOf(grid, 0)).toEqual({
      index: 0,
      x0: 0,
      y0: 0,
      x1: 576,
      y1: 576,
      width: 576,
      height: 576,
    });
    expect(rectPercent(grid, 0)).toEqual({
      left: '0%',
      top: '0%',
      width: '100%',
      height: '100%',
    });
  });

  it('matches drawRects for every parcel on narrow, wide, and mixed small fixtures', () => {
    const fixtures: BlockLayout[] = [
      layoutFromSizes([5, 2]), // 5 × 7 (taller than wide)
      layoutFromSizes([3, 1, 1]), // 4 × 3 (wider than tall)
      layoutFromSizes([5, 3, 2, 2, 1, 1, 1, 1, 4, 2, 1, 3]),
    ];

    for (const layout of fixtures) {
      const grid = gridFromBlockLayout(layout);
      const expected = drawRects(layout, ART_SIZE_PX);
      expect(grid.count).toBe(expected.length);

      for (let i = 0; i < expected.length; i++) {
        const want = expected[i];
        const got = rectOf(grid, i);
        expect(got).toEqual({
          index: i,
          x0: want.x0,
          y0: want.y0,
          x1: want.x1,
          y1: want.y1,
          width: want.x1 - want.x0,
          height: want.y1 - want.y0,
        });

        const pct = rectPercent(grid, i)!;
        expect(pct.left).toBe(`${(want.x0 / ART_SIZE_PX) * 100}%`);
        expect(pct.top).toBe(`${(want.y0 / ART_SIZE_PX) * 100}%`);
        expect(pct.width).toBe(`${((want.x1 - want.x0) / ART_SIZE_PX) * 100}%`);
        expect(pct.height).toBe(`${((want.y1 - want.y0) / ART_SIZE_PX) * 100}%`);
      }
    }
  });

  it('matches drawRects for every parcel of a generated 6,000-parcel layout', () => {
    const expected = drawRects(LAYOUT_6K, ART_SIZE_PX);

    expect(GRID_6K.count).toBe(6000);
    expect(GRID_6K.rects.length).toBe(6000 * 4);
    expect(GRID_6K.cells.length).toBe(LAYOUT_6K.width * LAYOUT_6K.height);

    const mismatches: number[] = [];
    for (let i = 0; i < expected.length; i++) {
      const want = expected[i];
      const got = rectOf(GRID_6K, i);
      if (
        !got ||
        got.index !== want.index ||
        got.x0 !== want.x0 ||
        got.y0 !== want.y0 ||
        got.x1 !== want.x1 ||
        got.y1 !== want.y1
      ) {
        mismatches.push(i);
      }
    }
    expect(mismatches).toEqual([]);
  });
});

describe('parcelAt & snapParcelAt', () => {
  it('hits its own parcel at centre, top-left, and interior near bottom-right on small fixtures', () => {
    const fixtures = [
      layoutFromSizes([5]),
      layoutFromSizes([5, 2]),
      layoutFromSizes([3, 1, 1]),
      layoutFromSizes([4, 4, 4, 4]),
      layoutFromSizes([5, 3, 2, 2, 1, 1, 1, 1, 4, 2, 1, 3]),
    ];

    for (const layout of fixtures) {
      const grid = gridFromBlockLayout(layout);
      for (let i = 0; i < grid.count; i++) {
        const r = rectOf(grid, i)!;
        expect(parcelAt(grid, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)).toBe(i);
        expect(parcelAt(grid, r.x0, r.y0)).toBe(i);
        expect(parcelAt(grid, r.x1 - 0.01, r.y1 - 0.01)).toBe(i);
      }
    }
  });

  it('centre of every rect in a 6,000-parcel layout hits its own parcel', () => {
    const missedCentres: number[] = [];
    const missedCorners: number[] = [];
    for (let i = 0; i < GRID_6K.count; i++) {
      const r = rectOf(GRID_6K, i)!;
      if (parcelAt(GRID_6K, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2) !== i) {
        missedCentres.push(i);
      }
      if (GRID_6K.padPx >= 1 && parcelAt(GRID_6K, r.x0, r.y0) !== i) {
        missedCorners.push(i);
      }
    }
    expect(missedCentres).toEqual([]);
    expect(missedCorners).toEqual([]);
  });

  it('returns -1 in gaps and snaps to the nearest parcel within 14 px', () => {
    // 5 × 5 over 2 × 2 has a > 40 px vertical gap between parcel 0 and parcel 1.
    const gridVert = gridFromBlockLayout(layoutFromSizes([5, 2]), 78319);
    const r0 = rectOf(gridVert, 0)!;
    const r1 = rectOf(gridVert, 1)!;
    expect(r1.y0 - r0.y1).toBeGreaterThan(28);
    const x = (r1.x0 + r1.x1) / 2;

    // 6 px below parcel 0 → gap (-1), snaps to 0.
    expect(parcelAt(gridVert, x, r0.y1 + 6)).toBe(-1);
    expect(snapParcelAt(gridVert, x, r0.y1 + 6)).toBe(0);

    // 7 px above parcel 1 → gap (-1), snaps to 1.
    expect(parcelAt(gridVert, x, r1.y0 - 7)).toBe(-1);
    expect(snapParcelAt(gridVert, x, r1.y0 - 7)).toBe(1);

    // Exact 14 px boundary snaps; 15 px does not snap with default maxPx=14.
    expect(parcelAt(gridVert, x, r0.y1 + 14)).toBe(-1);
    expect(snapParcelAt(gridVert, x, r0.y1 + 14)).toBe(0);
    expect(snapParcelAt(gridVert, x, r0.y1 + 15)).toBe(-1);
    expect(snapParcelAt(gridVert, x, r0.y1 + 15, 16)).toBe(0);

    // Midpoint > 14 px from both parcels stays -1.
    const midY = (r0.y1 + r1.y0) / 2;
    expect(parcelAt(gridVert, x, midY)).toBe(-1);
    expect(snapParcelAt(gridVert, x, midY)).toBe(-1);

    // Horizontal gap on a 2 × 2 block of 4 × 4 squares (~38 px gap).
    const gridQuad = gridFromBlockLayout(layoutFromSizes([4, 4, 4, 4]));
    const q0 = rectOf(gridQuad, 0)!;
    const q1 = rectOf(gridQuad, 1)!;
    expect(q1.x0 - q0.x1).toBeGreaterThan(32);
    const y = (q0.y0 + q0.y1) / 2;
    expect(parcelAt(gridQuad, q0.x1 + 5, y)).toBe(-1);
    expect(snapParcelAt(gridQuad, q0.x1 + 5, y)).toBe(0);
    expect(parcelAt(gridQuad, q1.x0 - 5, y)).toBe(-1);
    expect(snapParcelAt(gridQuad, q1.x0 - 5, y)).toBe(1);
    const midX = (q0.x1 + q1.x0) / 2;
    expect(snapParcelAt(gridQuad, midX, y, 14)).toBe(-1);
    // Deterministic lower-index tie-break when equidistant within larger maxPx.
    expect(snapParcelAt(gridQuad, midX, y, 25)).toBe(0);
  });

  it('agrees with brute-force nearest parcel on gap points of the 6,000-parcel layout', () => {
    const gapPoints: Array<{ u: number; v: number }> = [];
    for (let i = 0; i < GRID_6K.count && gapPoints.length < 60; i += 97) {
      const r = rectOf(GRID_6K, i)!;
      const u = r.x1 + 0.5;
      const v = (r.y0 + r.y1) / 2;
      if (u < ART_SIZE_PX && parcelAt(GRID_6K, u, v) === -1) {
        gapPoints.push({ u, v });
      }
    }
    expect(gapPoints.length).toBeGreaterThan(0);

    for (const { u, v } of gapPoints) {
      const snapped = snapParcelAt(GRID_6K, u, v, DEFAULT_SNAP_PX);
      expect(snapped).not.toBe(-1);
      expect(snapped).toBe(bruteForceNearest(GRID_6K, u, v, DEFAULT_SNAP_PX));
    }
  });

  it('returns -1 for out-of-bounds and non-finite coordinates', () => {
    const grid = gridFromBlockLayout(layoutFromSizes([5]));
    for (const [u, v] of [
      [-1, 100],
      [100, -1],
      [576, 100],
      [100, 576],
      [Number.NaN, 100],
      [100, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, 100],
    ]) {
      expect(parcelAt(grid, u, v)).toBe(-1);
    }
    expect(snapParcelAt(grid, -100, 100, 14)).toBe(-1);
    expect(snapParcelAt(grid, Number.NaN, 100, 14)).toBe(-1);
    expect(snapParcelAt(grid, 100, 100, -5)).toBe(0); // direct hit beats negative snap
    expect(snapParcelAt(grid, -5, 100, -5)).toBe(-1);
    expect(snapParcelAt(grid, -5, 100, Number.NaN)).toBe(-1);
  });
});

describe('neighbour navigation', () => {
  it('is symmetric on a regular 4 × 4 grid and stops at outer borders', () => {
    // 16 equal 2 × 2 squares pack into an exact 4 × 4 grid (8 × 8 cells).
    const grid = gridFromBlockLayout(layoutFromSizes(Array(16).fill(2)));
    expect(grid.gridWidth).toBe(8);
    expect(grid.gridHeight).toBe(8);

    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const i = row * 4 + col;
        const left = neighbour(grid, i, 'left');
        const right = neighbour(grid, i, 'right');
        const up = neighbour(grid, i, 'up');
        const down = neighbour(grid, i, 'down');

        expect(left).toBe(col > 0 ? i - 1 : i);
        expect(right).toBe(col < 3 ? i + 1 : i);
        expect(up).toBe(row > 0 ? i - 4 : i);
        expect(down).toBe(row < 3 ? i + 4 : i);

        if (col < 3) expect(neighbour(grid, right, 'left')).toBe(i);
        if (row < 3) expect(neighbour(grid, down, 'up')).toBe(i);
      }
    }
  });

  it('uses the cone fallback symmetrically when the centre ray misses (block 78,319 shape)', () => {
    // Parcel 0: 5 × 5 at (0, 0), centre x = 2.5; parcel 1: 2 × 2 at (0, 5).
    const grid = gridFromBlockLayout(layoutFromSizes([5, 2]), 78319);
    expect(neighbour(grid, 0, 'down')).toBe(1);
    expect(neighbour(grid, 1, 'up')).toBe(0);
    // Parcel 0 sits above parcel 1, not to its right.
    expect(neighbour(grid, 1, 'right')).toBe(1);
    expect(neighbour(grid, 0, 'up')).toBe(0);
    expect(neighbour(grid, 0, 'left')).toBe(0);
    expect(neighbour(grid, 0, 'right')).toBe(0);
    expect(neighbour(grid, 1, 'left')).toBe(1);
    expect(neighbour(grid, 1, 'down')).toBe(1);
  });

  it('crosses open cells symmetrically along a ray', () => {
    const parsed = parseLayoutResponse({
      height: 1,
      gridWidth: 6,
      gridHeight: 1,
      squares: [
        [0, 0, 1],
        [5, 0, 1],
      ],
    })!;
    const grid = buildParcelGrid(parsed);
    expect(neighbour(grid, 0, 'right')).toBe(1);
    expect(neighbour(grid, 1, 'left')).toBe(0);
    expect(neighbour(grid, 0, 'left')).toBe(0);
    expect(neighbour(grid, 1, 'right')).toBe(1);
  });

  it('never leaves the parcel set and strictly advances forward across a 6,000-parcel layout', () => {
    const bad: string[] = [];

    for (let i = 0; i < GRID_6K.count; i++) {
      const cx = GRID_6K.squares[i * 3] + GRID_6K.squares[i * 3 + 2] / 2;
      const cy = GRID_6K.squares[i * 3 + 1] + GRID_6K.squares[i * 3 + 2] / 2;

      for (const dir of ALL_DIRS) {
        const next = neighbour(GRID_6K, i, dir);
        if (!Number.isInteger(next) || next < 0 || next >= GRID_6K.count) {
          bad.push(`${i}:${dir}->${next}`);
          continue;
        }
        if (next === i) continue;

        const tx = GRID_6K.squares[next * 3] + GRID_6K.squares[next * 3 + 2] / 2;
        const ty = GRID_6K.squares[next * 3 + 1] + GRID_6K.squares[next * 3 + 2] / 2;
        const forward =
          dir === 'right' ? tx - cx : dir === 'left' ? cx - tx : dir === 'down' ? ty - cy : cy - ty;
        if (forward <= 0) {
          bad.push(`${i}:${dir}->${next}(fwd=${forward})`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('parcelMetres (world-scale parity) & parcelSummary', () => {
  it('matches world-scale gridOf, parcelRectsFrom, and parcelDimensionsFrom across a mixed block', () => {
    const rnd = lcg(612888);
    // Realistic mix of output totals spanning sizes 1..6 (0 sats up to 25 BTC).
    const buckets = [0, 50_000, 5_000_000, 100_000_000, 500_000_000, 5_000_000_000, 25_000_000_000];
    const sats: number[] = [1_250_715_964]; // 12.5 BTC coinbase (size 5)
    for (let i = 1; i < 250; i++) {
      sats.push(buckets[Math.floor(rnd() * buckets.length)]);
    }

    const blockLayout = layoutBlock(sats);
    const grid = gridFromBlockLayout(blockLayout, 612888);
    const worldGrid = gridOf(layoutOf(sats));
    const worldRects = parcelRectsFrom(sats);

    expect(grid.cellMetres).toBe(worldGrid.cell_x_m);
    expect(grid.count).toBe(worldRects.length);

    for (let i = 0; i < grid.count; i++) {
      const m = parcelMetres(grid, i)!;
      expect(m.edgeM).toBe(worldRects[i].w_m);
      expect(m.areaM2).toBe(worldRects[i].area_m2);
    }

    // Spot-check rounded centimetre figures against parcelDimensionsFrom.
    for (const idx of [0, 1, 42, 249]) {
      const m = parcelMetres(grid, idx)!;
      const dim = parcelDimensionsFrom(sats, idx)!;
      expect(Math.round(m.edgeM * 100) / 100).toBe(dim.w_m);
      expect(Math.round(m.areaM2 * 100) / 100).toBe(dim.area_m2);
    }
  });

  it('gives a 1-tx block the full 2,100 m × 2,100 m district', () => {
    const grid = gridFromBlockLayout(layoutBlock([5_000_000_000]), 1);
    expect(parcelMetres(grid, 0)).toEqual({ edgeM: 2100, areaM2: 4_410_000 });
    expect(parcelSummary(grid, 0, 1)).toBe('Parcel number 0, 2,100 by 2,100 metres, one of 1');
  });

  it('formats parcelSummary in fixed en-US locale', () => {
    // 50 × 50 grid → 42 m per cell; parcel 418 has size 2 → 84 m × 84 m.
    const squares: [number, number, number][] = [];
    for (let i = 0; i < 418; i++) {
      squares.push([i % 50, Math.floor(i / 50), 1]);
    }
    squares.push([0, 10, 2]); // index 418
    squares.push([2, 10, 1]); // index 419

    const parsed = parseLayoutResponse({
      height: 720143,
      gridWidth: 50,
      gridHeight: 50,
      squares,
    })!;
    const grid = buildParcelGrid(parsed);

    expect(parcelMetres(grid, 418)).toEqual({ edgeM: 84, areaM2: 7056 });
    expect(parcelSummary(grid, 418, 2561)).toBe('Parcel number 418, 84 by 84 metres, one of 2,561');
    expect(parcelSummary(grid, 418)).toBe('Parcel number 418, 84 by 84 metres, one of 420');
    expect(parcelSummary(grid, 418, Number.NaN)).toBe('Parcel number 418, 84 by 84 metres, one of 420');
    expect(parcelSummary(grid, 418, -10)).toBe('Parcel number 418, 84 by 84 metres, one of 420');
  });
});

describe('totality & helpers on bad indices and empty grids', () => {
  it('never throws on invalid indices or empty grids', () => {
    const validGrid = gridFromBlockLayout(layoutFromSizes([5, 2]));
    const emptyLayout: ParcelLayout = {
      height: 0,
      txCount: 0,
      gridLength: 0,
      gridWidth: 0,
      gridHeight: 0,
      sizes: [],
      squares: [],
      source: 'live',
    };
    const emptyGrid = buildParcelGrid(emptyLayout);

    const badIndices = [
      -1,
      validGrid.count,
      validGrid.count + 999,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];

    for (const bad of badIndices) {
      expect(rectOf(validGrid, bad)).toBeNull();
      expect(rectPercent(validGrid, bad)).toBeNull();
      expect(parcelMetres(validGrid, bad)).toBeNull();
      expect(parcelSizeCells(validGrid, bad)).toBe(-1);
      expect(neighbour(validGrid, bad, 'right')).toBe(-1);
      expect(parcelSummary(validGrid, bad, 100)).toBe('');
    }

    expect(parcelSizeCells(validGrid, 0)).toBe(5);
    expect(parcelSizeCells(validGrid, 1)).toBe(2);

    expect(emptyGrid.count).toBe(0);
    expect(parcelAt(emptyGrid, 100, 100)).toBe(-1);
    expect(snapParcelAt(emptyGrid, 100, 100)).toBe(-1);
    expect(rectOf(emptyGrid, 0)).toBeNull();
    expect(rectPercent(emptyGrid, 0)).toBeNull();
    expect(parcelMetres(emptyGrid, 0)).toBeNull();
    expect(parcelSizeCells(emptyGrid, 0)).toBe(-1);
    expect(neighbour(emptyGrid, 0, 'down')).toBe(-1);
    expect(parcelSummary(emptyGrid, 0, 0)).toBe('');
  });

  it('converts element coordinates to 576-space art coordinates safely', () => {
    expect(toArtCoords(180, 90, 360, 360)).toEqual({ u: 288, v: 144 });
    expect(toArtCoords(0, 0, 576, 576)).toEqual({ u: 0, v: 0 });
    expect(toArtCoords(10, 10, 0, 100)).toBeNull();
    expect(toArtCoords(10, 10, 100, -1)).toBeNull();
    expect(toArtCoords(Number.NaN, 10, 100, 100)).toBeNull();
    expect(toArtCoords(10, Number.POSITIVE_INFINITY, 100, 100)).toBeNull();
  });
});
