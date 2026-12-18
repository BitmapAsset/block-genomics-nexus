/**
 * drawRects is now `layoutRects` with the pad rounded, plus floor / ceil /
 * clamp. The parity test allows 1.5 px, which would not catch a change in the
 * rounding order, the clamping or offY. This test holds the new drawRects to
 * the exact output of the arithmetic it replaced (copied verbatim below from
 * the version before layoutRects existed), on layouts where grid / 4 is not a
 * whole number of pixels, so the rounded pad differs from the exact one.
 */

import fs from 'fs';
import path from 'path';
import { drawRects, layoutFromSizes, layoutRects, txSatsToSizes, type BlockLayout, type PixelRect } from '@/lib/bitmap-layout';
import { packFrame } from '@/lib/square-packing';

/** The pre-layoutRects drawRects, frozen. Do not edit: it is the reference. */
function referenceDrawRects(layout: Pick<BlockLayout, 'squares' | 'width' | 'height'>, px: number): PixelRect[] {
  if (layout.squares.length === 0) return [];
  const { extent } = packFrame({ contentWidth: layout.width, gridHeight: layout.height });
  const grid = px / (extent - 0.5);
  const pad = Math.round(grid / 4);
  const offX = (px - (layout.width * grid - 2 * pad)) / 2;
  const offY = (px - (extent * grid - 2 * pad)) / 2;
  const clamp = (v: number) => Math.min(Math.max(v, 0), px);
  return layout.squares.map(q => ({
    index: q.index,
    x0: clamp(Math.floor(offX + q.x * grid)),
    y0: clamp(Math.floor(offY + q.y * grid)),
    x1: clamp(Math.ceil(offX + (q.x + q.size) * grid - 2 * pad)),
    y1: clamp(Math.ceil(offY + (q.y + q.size) * grid - 2 * pad)),
  }));
}

const summary = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', '..', '__fixtures__', 'block-612888-summary.json'), 'utf8'),
) as { value: number[] };

const extentOf = (l: BlockLayout) => Math.max(l.width, l.height);

describe('drawRects equals the original arithmetic exactly', () => {
  const cases: [string, number[], number][] = [
    ['single square (extent 5)', [5], 5],
    ['wide 4 × 3 (extent 4)', [2, 2, 1, 1, 1, 1], 4],
    ['wide 5 × 4 (extent 5)', [3, 1, 1, 2, 1, 1], 5],
    ['square 4 × 4 (extent 4)', Array.from({ length: 16 }, () => 1), 4],
    ['tall 5 × 7 (extent 7)', [5, 2], 7],
  ];

  it.each(cases)('%s at px 100, 576, 1024', (_name, sizes, extent) => {
    const l = layoutFromSizes(sizes);
    expect(extentOf(l)).toBe(extent);
    for (const px of [100, 576, 1024]) {
      expect(drawRects(l, px)).toEqual(referenceDrawRects(l, px));
    }
  });

  it('the small cases at px 100 have a non-integer grid / 4 (the rounded pad matters)', () => {
    for (const [, sizes] of cases) {
      const q = 100 / (extentOf(layoutFromSizes(sizes)) - 0.5) / 4;
      expect(Number.isInteger(q)).toBe(false);
      expect(Math.round(q)).not.toBe(q);
    }
  });

  it('block 612,888 (47 × 50) at px 100, 576, 1024', () => {
    const l = layoutFromSizes(txSatsToSizes(summary.value));
    expect([l.width, l.height]).toEqual([47, 50]);
    for (const px of [100, 576, 1024]) {
      const got = drawRects(l, px);
      expect(got).toHaveLength(summary.value.length);
      expect(got).toEqual(referenceDrawRects(l, px));
    }
  });

  it('an empty layout has no rectangles', () => {
    const l = layoutFromSizes([]);
    expect(drawRects(l, 100)).toEqual([]);
    expect(layoutRects(l, 100)).toEqual([]);
  });
});

describe('layoutRects, computed by hand', () => {
  // Sides 3,1,1,2,1,1 pack to (0,0)3 (3,0)1 (4,0)1 (3,1)2 (0,3)1 (1,3)1, 5 wide,
  // 4 tall, extent 5. On a span of 9: grid = 9 / 4.5 = 2.
  const l = layoutFromSizes([3, 1, 1, 2, 1, 1]);
  const squares = [[0, 0, 3], [3, 0, 1], [4, 0, 1], [3, 1, 2], [0, 3, 1], [1, 3, 1]];

  it('exact pad (grid / 4 = 0.5): offX = offY = 0, side (s − ½)·grid', () => {
    // offX = (9 − (5·2 − 1)) / 2 = 0; x0 = 2x, x1 = 2x + 2s − 1.
    expect(layoutRects(l, 9)).toEqual(squares.map(([x, y, s], index) => ({
      index, x0: 2 * x, y0: 2 * y, x1: 2 * x + 2 * s - 1, y1: 2 * y + 2 * s - 1,
    })));
  });

  it('rounded pad (round(0.5) = 1): offX = offY = 0.5, side s·grid − 2', () => {
    // offX = (9 − (10 − 2)) / 2 = 0.5, offY = (9 − (10 − 2)) / 2 = 0.5 = round(g/4) − g/4.
    expect(layoutRects(l, 9, true)).toEqual(squares.map(([x, y, s], index) => ({
      index, x0: 0.5 + 2 * x, y0: 0.5 + 2 * y, x1: 0.5 + 2 * x + 2 * s - 2, y1: 0.5 + 2 * y + 2 * s - 2,
    })));
  });

  it('a single square fills the span exactly; with a rounded pad it shifts by round(g/4) − g/4', () => {
    const one = layoutFromSizes([5]);
    const [r] = layoutRects(one, 100);
    expect(r.x0).toBeCloseTo(0, 9);
    expect(r.y0).toBeCloseTo(0, 9);
    expect(r.x1).toBeCloseTo(100, 9);
    expect(r.y1).toBeCloseTo(100, 9);
    const g = 100 / 4.5;
    const d = Math.round(g / 4) - g / 4; // 6 − 5.555… = 0.444…
    const [q] = layoutRects(one, 100, true);
    expect(q.x0).toBeCloseTo(d, 9);
    expect(q.y0).toBeCloseTo(d, 9);
    expect(q.x1).toBeCloseTo(100 - d, 9);
    expect(q.y1).toBeCloseTo(100 - d, 9);
    expect(drawRects(one, 100)).toEqual([{ index: 0, x0: 0, y0: 0, x1: 100, y1: 100 }]);
  });
});
