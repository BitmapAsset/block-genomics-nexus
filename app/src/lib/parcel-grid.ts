/**
 * Pure spatial index, hit-testing, navigation and metre helpers for interactive
 * top-down parcels on `/block/<height>`.
 *
 * Pure TypeScript: no React, no DOM, no server/DB imports so client overlays
 * can bundle it safely. Pixel rectangles come directly from `drawRects(layout, 576)`
 * in `@/lib/bitmap-layout`; metre scale mirrors `@/lib/world-scale` using
 * `packFrame` from `@/lib/square-packing` (see `components/nexus/hud/scale.ts`
 * for why browser code cannot import `@/lib/world-scale` directly — it reaches
 * `@/lib/prisma` through `@/lib/block-summary`; unit tests pin exact parity).
 */

import { drawRects } from '@/lib/bitmap-layout';
import { packFrame, type PackedSquare } from '@/lib/square-packing';

/** Canonical block artwork dimension in pixels (matches the 576 × 576 PNG). */
export const ART_SIZE_PX = 576;

/** District edge in metres (pinned by test to `BLOCK_EDGE_M` in `@/lib/world-scale`). */
export const BLOCK_EDGE_M = 2100;

/** Maximum number of parcels accepted by `parseLayoutResponse`. */
export const MAX_PARCELS = 20_000;

/** Maximum cell count (`gridWidth * gridHeight`) accepted to prevent OOM on hostile JSON. */
export const MAX_GRID_CELLS = 4_000_000;

/** Default pointer/tap snap radius in 576-space pixels when a point lands in a gap. */
export const DEFAULT_SNAP_PX = 14;

/** Transaction / parcel index of the block's coinbase parcel. */
export const COINBASE_INDEX = 0;

/** Display badge label for the coinbase parcel. */
export const COINBASE_LABEL = 'Coinbase';

/** Cardinal navigation directions for keyboard parcel stepping. */
export type ParcelDirection = 'up' | 'down' | 'left' | 'right';

/** Validated `/api/v1/blocks/<h>/layout` payload adapted for `drawRects` and `buildParcelGrid`. */
export interface ParcelLayout {
  readonly height: number;
  readonly txCount: number;
  readonly gridLength: number;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly sizes: readonly number[];
  readonly squares: readonly PackedSquare[];
  readonly source: string;
}

/** Flat typed-array spatial index for a block's parcels in 576 px art space and cell space. */
export interface ParcelGrid {
  readonly height: number;
  readonly count: number;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly gridLength: number;
  /** Drawing frame extent in cells: `Math.max(gridWidth, gridHeight, 1)` from `packFrame`. */
  readonly extent: number;
  /** Metres per grid cell: `BLOCK_EDGE_M / extent` (matches `world-scale.ts` `gridOf`). */
  readonly cellMetres: number;
  readonly artSizePx: number;
  /** 576-space pixel rects from `drawRects`, packed as `[x0, y0, x1, y1]` at offset `i * 4`. */
  readonly rects: Float32Array;
  /** Cell-to-parcel lookup of length `gridWidth * gridHeight` (`cy * gridWidth + cx`); `-1` for empty. */
  readonly cells: Int32Array;
  /** Per-parcel grid placement packed as `[x, y, size]` at offset `i * 3`. */
  readonly squares: Int32Array;
  /** Inversion constants matching `drawRects(layout, 576)` for O(1) pointer mapping. */
  readonly gridPx: number;
  readonly padPx: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

/** A parcel's rectangle in 576-space pixels, matching `drawRects(layout, 576)`. */
export interface ParcelPixelRect {
  readonly index: number;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly width: number;
  readonly height: number;
}

/** A parcel's box expressed as unrounded CSS percentage strings (`"..."%`) for inline styles. */
export interface ParcelPercentRect {
  readonly left: string;
  readonly top: string;
  readonly width: string;
  readonly height: string;
}

/** Real-world parcel dimensions in metres (matches `world-scale.ts` `parcelRectsFrom`). */
export interface ParcelMetres {
  readonly edgeM: number;
  readonly areaM2: number;
}

/** Art-space coordinates in `[0, ART_SIZE_PX]` pixels. */
export interface ArtPoint {
  readonly u: number;
  readonly v: number;
}

const EN_US_INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const EN_US_SUBM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isPosInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function isValidIndex(grid: ParcelGrid, index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < grid.count;
}

function pointInRect(rects: Float32Array, index: number, u: number, v: number): boolean {
  const off = index * 4;
  return u >= rects[off] && u < rects[off + 2] && v >= rects[off + 1] && v < rects[off + 3];
}

function distSqToRect(rects: Float32Array, index: number, u: number, v: number): number {
  const off = index * 4;
  const x0 = rects[off];
  const y0 = rects[off + 1];
  const x1 = rects[off + 2];
  const y1 = rects[off + 3];
  const dx = u < x0 ? x0 - u : u > x1 ? u - x1 : 0;
  const dy = v < y0 ? y0 - v : v > y1 ? v - y1 : 0;
  return dx * dx + dy * dy;
}

function formatMetreEdge(edgeM: number): string {
  if (edgeM > 0 && edgeM < 1) return EN_US_SUBM.format(edgeM);
  return EN_US_INT.format(normalizeZero(Math.round(edgeM)));
}

/** True when `index` is the block's coinbase parcel (`0`). */
export function isCoinbaseParcel(index: number): boolean {
  return index === COINBASE_INDEX;
}

/**
 * Strictly validate a raw JSON response from `GET /api/v1/blocks/<h>/layout`.
 * Returns `null` on any malformed, empty, out-of-grid, unavailable, or oversized payload.
 */
export function parseLayoutResponse(json: unknown): ParcelLayout | null {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const raw = json as Record<string, unknown>;

  if (!isNonNegInt(raw.height)) return null;
  if (!isPosInt(raw.gridWidth) || !isPosInt(raw.gridHeight)) return null;
  if (raw.gridWidth > MAX_GRID_CELLS || raw.gridHeight > MAX_GRID_CELLS) return null;
  if (raw.gridWidth * raw.gridHeight > MAX_GRID_CELLS) return null;

  if (!Array.isArray(raw.squares)) return null;
  const rawSquares = raw.squares as unknown[];
  const count = rawSquares.length;
  if (count === 0 || count > MAX_PARCELS) return null;

  const height = normalizeZero(raw.height);
  const gridWidth = raw.gridWidth;
  const gridHeight = raw.gridHeight;

  let txCount = count;
  if (raw.txCount !== undefined) {
    if (!isPosInt(raw.txCount) || raw.txCount !== count) return null;
    txCount = raw.txCount;
  }

  let gridLength = gridWidth;
  if (raw.gridLength !== undefined) {
    if (!isPosInt(raw.gridLength)) return null;
    gridLength = raw.gridLength;
  }

  let source = 'live';
  if (raw.source !== undefined) {
    if (typeof raw.source !== 'string' || raw.source.length === 0 || raw.source === 'unavailable') {
      return null;
    }
    source = raw.source;
  }

  let rawSizes: unknown[] | null = null;
  if (raw.sizes !== undefined) {
    if (!Array.isArray(raw.sizes) || raw.sizes.length !== count) return null;
    rawSizes = raw.sizes as unknown[];
  }

  const squares: PackedSquare[] = new Array(count);
  const sizes: number[] = new Array(count);

  for (let i = 0; i < count; i++) {
    const entry = rawSquares[i];
    if (!Array.isArray(entry) || entry.length !== 3) return null;
    const xRaw = entry[0];
    const yRaw = entry[1];
    const sizeRaw = entry[2];
    if (!isNonNegInt(xRaw) || !isNonNegInt(yRaw) || !isPosInt(sizeRaw)) return null;

    const x = normalizeZero(xRaw);
    const y = normalizeZero(yRaw);
    const size = sizeRaw;
    if (x >= gridWidth || y >= gridHeight || size > gridWidth || size > gridHeight) return null;
    if (x + size > gridWidth || y + size > gridHeight) return null;

    if (rawSizes !== null) {
      const s = rawSizes[i];
      if (!isPosInt(s) || s !== size) return null;
    }

    squares[i] = { index: i, x, y, size };
    sizes[i] = size;
  }

  return {
    height,
    txCount,
    gridLength,
    gridWidth,
    gridHeight,
    sizes,
    squares,
    source,
  };
}

/**
 * Build the flat typed-array spatial index for a validated `ParcelLayout`.
 * Computes exact 576 px rects via `drawRects`, stamps the `Int32Array` cell grid,
 * and caches the inversion and world-scale constants.
 */
export function buildParcelGrid(layout: ParcelLayout): ParcelGrid {
  const safeW = isNonNegInt(layout.gridWidth) && layout.gridWidth <= MAX_GRID_CELLS ? layout.gridWidth : 0;
  const safeH = isNonNegInt(layout.gridHeight) && layout.gridHeight <= MAX_GRID_CELLS ? layout.gridHeight : 0;
  const validGrid = safeW > 0 && safeH > 0 && safeW * safeH <= MAX_GRID_CELLS;
  const gridWidth = validGrid ? safeW : 0;
  const gridHeight = validGrid ? safeH : 0;

  const rawSquares = Array.isArray(layout.squares) ? layout.squares : [];
  const count = validGrid ? Math.min(rawSquares.length, MAX_PARCELS) : 0;

  const { extent } = packFrame({ contentWidth: gridWidth, gridHeight });
  const cellMetres = BLOCK_EDGE_M / extent;
  const gridPx = ART_SIZE_PX / (extent - 0.5);
  const padPx = Math.round(gridPx / 4);
  const offsetX = (ART_SIZE_PX - (gridWidth * gridPx - 2 * padPx)) / 2;
  const offsetY = (ART_SIZE_PX - (extent * gridPx - 2 * padPx)) / 2;

  const rects = new Float32Array(count * 4);
  const cells = new Int32Array(gridWidth * gridHeight);
  cells.fill(-1);
  const squares = new Int32Array(count * 3);

  if (count > 0) {
    const adapted: PackedSquare[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const q = rawSquares[i];
      const x = q && isNonNegInt(q.x) ? normalizeZero(q.x) : 0;
      const y = q && isNonNegInt(q.y) ? normalizeZero(q.y) : 0;
      const size = q && isPosInt(q.size) ? q.size : 1;
      adapted[i] = { index: i, x, y, size };

      const sOff = i * 3;
      squares[sOff] = x;
      squares[sOff + 1] = y;
      squares[sOff + 2] = size;

      const xEnd = Math.min(gridWidth, x + size);
      const yEnd = Math.min(gridHeight, y + size);
      for (let cy = y; cy < yEnd; cy++) {
        const rowOff = cy * gridWidth;
        for (let cx = x; cx < xEnd; cx++) {
          cells[rowOff + cx] = i;
        }
      }
    }

    const drawn = drawRects({ squares: adapted, width: gridWidth, height: gridHeight }, ART_SIZE_PX);
    for (let i = 0; i < count; i++) {
      const r = drawn[i];
      const rOff = i * 4;
      rects[rOff] = r.x0;
      rects[rOff + 1] = r.y0;
      rects[rOff + 2] = r.x1;
      rects[rOff + 3] = r.y1;
    }
  }

  return {
    height: isNonNegInt(layout.height) ? normalizeZero(layout.height) : 0,
    count,
    gridWidth,
    gridHeight,
    gridLength: isNonNegInt(layout.gridLength) ? normalizeZero(layout.gridLength) : gridWidth,
    extent,
    cellMetres,
    artSizePx: ART_SIZE_PX,
    rects,
    cells,
    squares,
    gridPx,
    padPx,
    offsetX,
    offsetY,
  };
}

/**
 * Convert element-local CSS coordinates `(x, y)` inside a rendered `width × height`
 * artwork box into 576-space pixels `(u, v)`. Returns `null` on invalid box or coords.
 */
export function toArtCoords(x: number, y: number, width: number, height: number): ArtPoint | null {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return {
    u: (x / width) * ART_SIZE_PX,
    v: (y / height) * ART_SIZE_PX,
  };
}

/**
 * O(1) hit-test in 576-space pixels. Returns the parcel index `i` whose `drawRects`
 * rectangle `[x0, x1) × [y0, y1)` contains `(u, v)`, or `-1` in gaps / out of bounds.
 */
export function parcelAt(grid: ParcelGrid, u: number, v: number): number {
  if (
    grid.count === 0 ||
    !Number.isFinite(u) ||
    !Number.isFinite(v) ||
    u < 0 ||
    u >= grid.artSizePx ||
    v < 0 ||
    v >= grid.artSizePx
  ) {
    return -1;
  }

  const { gridWidth, gridHeight, gridPx, offsetX, offsetY, cells, rects } = grid;

  // Fast path: direct cell inversion covers the interior of every parcel.
  const cx = Math.floor((u - offsetX) / gridPx);
  const cy = Math.floor((v - offsetY) / gridPx);
  if (cx >= 0 && cx < gridWidth && cy >= 0 && cy < gridHeight) {
    const idx = cells[cy * gridWidth + cx];
    if (idx !== -1 && pointInRect(rects, idx, u, v)) {
      return idx;
    }
  }

  // Exact parity fallback: floor/ceil rounding in drawRects can shift a rect edge by
  // < 1 px across a cell boundary; check only the bounded cell neighbourhood that can overlap (u, v).
  const loX = Math.max(0, Math.floor((u - 1 - offsetX) / gridPx));
  const hiX = Math.min(gridWidth - 1, Math.floor((u + 1 - offsetX) / gridPx));
  const loY = Math.max(0, Math.floor((v - 1 - offsetY) / gridPx));
  const hiY = Math.min(gridHeight - 1, Math.floor((v + 1 - offsetY) / gridPx));

  for (let y = loY; y <= hiY; y++) {
    const rowOff = y * gridWidth;
    for (let x = loX; x <= hiX; x++) {
      const idx = cells[rowOff + x];
      if (idx !== -1 && pointInRect(rects, idx, u, v)) {
        return idx;
      }
    }
  }

  return -1;
}

/**
 * Hit-test with gap snapping: returns `parcelAt(grid, u, v)` when directly over a parcel,
 * otherwise returns the nearest parcel whose `drawRects` rect lies within `maxPx` (default `14`)
 * of `(u, v)` in Euclidean 576-space pixels, or `-1` if none is within range.
 */
export function snapParcelAt(
  grid: ParcelGrid,
  u: number,
  v: number,
  maxPx: number = DEFAULT_SNAP_PX,
): number {
  const direct = parcelAt(grid, u, v);
  if (direct !== -1) return direct;
  if (
    grid.count === 0 ||
    !Number.isFinite(u) ||
    !Number.isFinite(v) ||
    !Number.isFinite(maxPx) ||
    maxPx < 0
  ) {
    return -1;
  }

  const maxDistSq = maxPx * maxPx;
  const { gridWidth, gridHeight, gridPx, offsetX, offsetY, cells, rects, count } = grid;

  const loX = Math.max(0, Math.floor((u - maxPx - 1 - offsetX) / gridPx));
  const hiX = Math.min(gridWidth - 1, Math.floor((u + maxPx + 1 - offsetX) / gridPx));
  const loY = Math.max(0, Math.floor((v - maxPx - 1 - offsetY) / gridPx));
  const hiY = Math.min(gridHeight - 1, Math.floor((v + maxPx + 1 - offsetY) / gridPx));

  if (loX > hiX || loY > hiY) return -1;

  let bestIdx = -1;
  let bestDistSq = maxDistSq;

  const windowCells = (hiX - loX + 1) * (hiY - loY + 1);
  if (windowCells > count) {
    for (let i = 0; i < count; i++) {
      const d = distSqToRect(rects, i, u, v);
      if (d < bestDistSq || (d === bestDistSq && (bestIdx === -1 || i < bestIdx))) {
        bestDistSq = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  for (let y = loY; y <= hiY; y++) {
    const rowOff = y * gridWidth;
    let prev = -1;
    for (let x = loX; x <= hiX; x++) {
      const idx = cells[rowOff + x];
      if (idx === -1 || idx === prev) continue;
      prev = idx;
      const d = distSqToRect(rects, idx, u, v);
      if (d < bestDistSq || (d === bestDistSq && (bestIdx === -1 || idx < bestIdx))) {
        bestDistSq = d;
        bestIdx = idx;
      }
    }
  }

  return bestIdx;
}

/** Parcel `index`'s pixel rectangle in 576-space, or `null` for an out-of-range/invalid index. */
export function rectOf(grid: ParcelGrid, index: number): ParcelPixelRect | null {
  if (!isValidIndex(grid, index)) return null;
  const i = normalizeZero(index);
  const off = i * 4;
  const x0 = grid.rects[off];
  const y0 = grid.rects[off + 1];
  const x1 = grid.rects[off + 2];
  const y1 = grid.rects[off + 3];
  return {
    index: i,
    x0,
    y0,
    x1,
    y1,
    width: x1 - x0,
    height: y1 - y0,
  };
}

/**
 * Parcel `index`'s box as CSS percentage strings (`left`, `top`, `width`, `height`)
 * derived directly from the 576-space rect without intermediate rounding, or `null` on bad index.
 */
export function rectPercent(grid: ParcelGrid, index: number): ParcelPercentRect | null {
  const r = rectOf(grid, index);
  if (!r) return null;
  const px = grid.artSizePx;
  return {
    left: `${(r.x0 / px) * 100}%`,
    top: `${(r.y0 / px) * 100}%`,
    width: `${(r.width / px) * 100}%`,
    height: `${(r.height / px) * 100}%`,
  };
}

/** Parcel `index`'s square side length in grid cells (`>= 1`), or `-1` on bad index. */
export function parcelSizeCells(grid: ParcelGrid, index: number): number {
  if (!isValidIndex(grid, index)) return -1;
  return grid.squares[normalizeZero(index) * 3 + 2];
}

/**
 * Nearest parcel in `dir` from the centre of parcel `index`: casts a direct ray across
 * the cell grid first, then falls back to a small forward cone when the straight ray
 * meets only open cells. Returns `index` when no neighbour exists in `dir`, or `-1`
 * when `index` is out of range / invalid.
 */
export function neighbour(grid: ParcelGrid, index: number, dir: ParcelDirection): number {
  if (!isValidIndex(grid, index)) return -1;
  const i = normalizeZero(index);

  let dx = 0;
  let dy = 0;
  if (dir === 'right') dx = 1;
  else if (dir === 'left') dx = -1;
  else if (dir === 'down') dy = 1;
  else if (dir === 'up') dy = -1;
  else return i;

  const { gridWidth, gridHeight, cells, squares } = grid;
  const sOff = i * 3;
  const qx = squares[sOff];
  const qy = squares[sOff + 1];
  const size = squares[sOff + 2];
  const cx = qx + size / 2;
  const cy = qy + size / 2;

  const horizontal = dx !== 0;
  const mainLimit = horizontal ? gridWidth : gridHeight;
  const perpLimit = horizontal ? gridHeight : gridWidth;
  const startMain = horizontal
    ? (dx > 0 ? qx + size : qx - 1)
    : (dy > 0 ? qy + size : qy - 1);
  const mainStep = horizontal ? dx : dy;
  const perpCenter = horizontal ? cy : cx;

  // 1 central cell for odd sizes, 2 symmetric central cells for even sizes.
  const perpLo = Math.floor(perpCenter - 0.5);
  const perpHi = Math.floor(perpCenter);

  const cellAt = (m: number, p: number): number => {
    if (m < 0 || m >= mainLimit || p < 0 || p >= perpLimit) return -1;
    return horizontal ? cells[p * gridWidth + m] : cells[m * gridWidth + p];
  };

  const centreDistSq = (candidate: number): number => {
    const cOff = candidate * 3;
    const tx = squares[cOff] + squares[cOff + 2] / 2;
    const ty = squares[cOff + 1] + squares[cOff + 2] / 2;
    const ddx = tx - cx;
    const ddy = ty - cy;
    return ddx * ddx + ddy * ddy;
  };

  const pickBetter = (a: number, b: number): number => {
    if (a === -1) return b;
    if (b === -1 || a === b) return a;
    const da = centreDistSq(a);
    const db = centreDistSq(b);
    if (da < db) return a;
    if (db < da) return b;
    return a < b ? a : b;
  };

  // Stage 1: direct ray from parcel centre across cells.
  for (let m = startMain; m >= 0 && m < mainLimit; m += mainStep) {
    let hit = -1;
    const c1 = cellAt(m, perpLo);
    if (c1 !== -1 && c1 !== i) hit = c1;
    if (perpHi !== perpLo) {
      const c2 = cellAt(m, perpHi);
      if (c2 !== -1 && c2 !== i) hit = pickBetter(hit, c2);
    }
    if (hit !== -1) return hit;
  }

  // Stage 2: small forward cone fallback (±2 cells minimum, widening gently with distance,
  // constrained to candidates whose centre lies in the forward ±45° quadrant).
  const baseRadius = Math.max(2, Math.floor(size / 2));
  let best = -1;
  let bestScore = Infinity;
  let bestCentreDistSq = Infinity;

  for (let m = startMain, step = 1; m >= 0 && m < mainLimit; m += mainStep, step++) {
    if (best !== -1 && step * step + 1 > bestScore) break;
    const coneRadius = baseRadius + Math.floor((step - 1) / 2);
    for (let off = 1; off <= coneRadius; off++) {
      const score = step * step + off * off;
      if (score > bestScore) break;
      const pNeg = perpLo - off;
      const pPos = perpHi + off;
      for (let side = 0; side < 2; side++) {
        const p = side === 0 ? pNeg : pPos;
        const c = cellAt(m, p);
        if (c === -1 || c === i) continue;

        const cOff = c * 3;
        const ddx = squares[cOff] + squares[cOff + 2] / 2 - cx;
        const ddy = squares[cOff + 1] + squares[cOff + 2] / 2 - cy;
        const fwd = ddx * dx + ddy * dy;
        const lat = Math.abs(ddx * dy + ddy * dx);
        if (fwd <= 0 || lat > fwd) continue;

        const cd = ddx * ddx + ddy * ddy;
        if (
          score < bestScore ||
          (score === bestScore && (cd < bestCentreDistSq || (cd === bestCentreDistSq && c < best)))
        ) {
          best = c;
          bestScore = score;
          bestCentreDistSq = cd;
        }
      }
    }
  }

  return best !== -1 ? best : i;
}

/**
 * Real-world edge length and area in metres for parcel `index`, matching `world-scale.ts`
 * (`edgeM = size * (2100 / extent)`, `areaM2 = edgeM * edgeM`), or `null` on bad index.
 */
export function parcelMetres(grid: ParcelGrid, index: number): ParcelMetres | null {
  if (!isValidIndex(grid, index)) return null;
  const size = grid.squares[normalizeZero(index) * 3 + 2];
  const edgeM = size * grid.cellMetres;
  return { edgeM, areaM2: edgeM * edgeM };
}

/**
 * Screen-reader / telemetry summary string in fixed `en-US` number format, e.g.
 * `"Parcel number 418, 84 by 84 metres, one of 2,561"`. Returns `""` on an invalid parcel index.
 */
export function parcelSummary(
  grid: ParcelGrid,
  index: number,
  total: number = grid.count,
): string {
  const m = parcelMetres(grid, index);
  if (!m) return '';
  const i = normalizeZero(index);
  const safeTotal =
    typeof total === 'number' && Number.isFinite(total) && total >= 0
      ? normalizeZero(Math.floor(total))
      : grid.count;
  const edge = formatMetreEdge(m.edgeM);
  return `Parcel number ${EN_US_INT.format(i)}, ${edge} by ${edge} metres, one of ${EN_US_INT.format(safeTotal)}`;
}
