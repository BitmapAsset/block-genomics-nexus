/**
 * The 3D district draws every parcel as the rectangle the canonical 2D bitmap
 * draws (ordinals-wallet/bitmap-renderer, Magic Eden): pitch span / (extent − 0.5),
 * a half-cell gap off the east and south edges, anchored top-left, centred
 * horizontally on the drawn width, top-aligned, transaction 0 at the top-left.
 * Seen from above (+x east, +z south) the district overlays the thumbnail.
 *
 * Before this rule the 3D path used a pitch of span / extent, a fixed 0.15-unit
 * gap off both sides, centred each square in its cell and centred the content
 * vertically. On busy blocks the fixed gap ate the small parcels: from extent
 * 133 every 1 × 1 parcel sat at a 0.001 floor.
 *
 * `world3d` is the 3D path as ParcelView's `mondrianLayout` runs it (the
 * component pulls in three.js and cannot be imported here; the source guard in
 * block-summary-layout.test.ts pins that wiring).
 */

import fs from 'fs';
import path from 'path';
import { drawRects, layoutFromSizes, txSatsToSizes, worldRects, type WorldRect } from '@/lib/bitmap-layout';
import { packSquares } from '@/lib/square-packing';

const BLOCK_SIZE = 20;
const HALF = BLOCK_SIZE / 2;

function world3d(sizes: readonly number[]): WorldRect[] {
  const packed = packSquares(sizes.map((size, index) => ({ index, size })));
  return worldRects({ squares: packed.squares, width: packed.contentWidth, height: packed.gridHeight }, BLOCK_SIZE);
}

/** A world rect as edges in units of the district span, from its top-left corner. */
function unitEdges(r: WorldRect) {
  return {
    x0: (r.x - r.width / 2 + HALF) / BLOCK_SIZE,
    y0: (r.z - r.depth / 2 + HALF) / BLOCK_SIZE,
    x1: (r.x + r.width / 2 + HALF) / BLOCK_SIZE,
    y1: (r.z + r.depth / 2 + HALF) / BLOCK_SIZE,
  };
}

describe('edge cases', () => {
  it('a one-transaction block fills the district, centred on the origin', () => {
    const [r] = world3d([5]);
    expect(r.x).toBeCloseTo(0, 9);
    expect(r.z).toBeCloseTo(0, 9);
    expect(r.width).toBeCloseTo(BLOCK_SIZE, 9);
    expect(r.depth).toBeCloseTo(BLOCK_SIZE, 9);
  });

  it('an empty block has no parcels', () => {
    expect(world3d([])).toEqual([]);
  });
});

describe('a small block, computed by hand', () => {
  // Sides 3,1,1,2,1,1: Σ s² = 17, row length ⌈√17⌉ = 5. The packer places
  // (0,0)3 (3,0)1 (4,0)1 (3,1)2 (0,3)1 (1,3)1: content 5 wide, 4 tall, extent 5.
  // grid = 20 / 4.5 = 40/9, pad = 10/9, offX = (20 − (5·40/9 − 20/9)) / 2 = 0,
  // offY = 0. A square at (x, y) of side s spans x·g .. (x + s − ½)·g, so its
  // centre is (x + (s − ½)/2)·g − 10 and its side (s − ½)·g.
  const sizes = [3, 1, 1, 2, 1, 1];
  const expected = [
    { index: 0, x: -40 / 9, z: -40 / 9, width: 100 / 9, depth: 100 / 9 },
    { index: 1, x: 40 / 9, z: -80 / 9, width: 20 / 9, depth: 20 / 9 },
    { index: 2, x: 80 / 9, z: -80 / 9, width: 20 / 9, depth: 20 / 9 },
    { index: 3, x: 60 / 9, z: -20 / 9, width: 60 / 9, depth: 60 / 9 },
    { index: 4, x: -80 / 9, z: 40 / 9, width: 20 / 9, depth: 20 / 9 },
    { index: 5, x: -40 / 9, z: 40 / 9, width: 20 / 9, depth: 20 / 9 },
  ];

  it('packs where the hand computation assumes', () => {
    const l = layoutFromSizes(sizes);
    expect(l.squares.map((q) => [q.x, q.y, q.size])).toEqual([
      [0, 0, 3], [3, 0, 1], [4, 0, 1], [3, 1, 2], [0, 3, 1], [1, 3, 1],
    ]);
    expect([l.width, l.height]).toEqual([5, 4]);
  });

  it('gives each parcel the hand-computed centre and footprint', () => {
    const got = world3d(sizes);
    expect(got).toHaveLength(expected.length);
    got.forEach((r, i) => {
      expect(r.index).toBe(expected[i].index);
      expect(r.x).toBeCloseTo(expected[i].x, 9);
      expect(r.z).toBeCloseTo(expected[i].z, 9);
      expect(r.width).toBeCloseTo(expected[i].width, 9);
      expect(r.depth).toBeCloseTo(expected[i].depth, 9);
    });
  });

  it('puts transaction 0 at the north-west corner of the district', () => {
    const [cb] = world3d(sizes);
    expect(cb.x - cb.width / 2).toBeCloseTo(-HALF, 9);
    expect(cb.z - cb.depth / 2).toBeCloseTo(-HALF, 9);
  });
});

describe('a busy block (extent ≥ 134)', () => {
  // A size-5 coinbase, then 7,000 transactions of sides 4, 2 and 1.
  const sizes = [5, ...Array.from({ length: 7000 }, (_, i) => (i % 11 === 0 ? 4 : i % 5 === 0 ? 2 : 1))];
  const layout = layoutFromSizes(sizes);
  const extent = Math.max(layout.width, layout.height);
  const rects = world3d(sizes);
  const grid = BLOCK_SIZE / (extent - 0.5);

  it('is past the extent where the old fixed gap floored every 1 × 1 parcel', () => {
    expect(extent).toBeGreaterThanOrEqual(134);
  });

  it('draws every parcel (s − ½) cells wide: no floor, side ratio (s − ½) / ½', () => {
    const one = rects.find((r) => sizes[r.index] === 1)!;
    expect(one.width).toBeCloseTo(0.5 * grid, 9);
    expect(one.width).toBeGreaterThan(0.05);
    for (const r of rects) {
      const s = sizes[r.index];
      expect(r.width).toBeCloseTo(r.depth, 9);
      expect(r.width / one.width).toBeCloseTo((s - 0.5) / 0.5, 9);
    }
  });

  it('keeps every parcel inside the district and no two parcels overlapping', () => {
    const eps = 1e-9;
    const boxes = rects.map((r) => [r.x - r.width / 2, r.z - r.depth / 2, r.x + r.width / 2, r.z + r.depth / 2]);
    for (const [x0, z0, x1, z1] of boxes) {
      expect(x0).toBeGreaterThanOrEqual(-HALF - eps);
      expect(z0).toBeGreaterThanOrEqual(-HALF - eps);
      expect(x1).toBeLessThanOrEqual(HALF + eps);
      expect(z1).toBeLessThanOrEqual(HALF + eps);
    }
    // Sweep along x: only boxes whose x ranges meet can overlap.
    const order = boxes.map((_, i) => i).sort((a, b) => boxes[a][0] - boxes[b][0]);
    let overlaps = 0;
    for (let a = 0; a < order.length; a++) {
      const A = boxes[order[a]];
      for (let b = a + 1; b < order.length && boxes[order[b]][0] < A[2] - eps; b++) {
        const B = boxes[order[b]];
        if (B[1] < A[3] - eps && A[1] < B[3] - eps) overlaps++;
      }
    }
    expect(overlaps).toBe(0);
  });
});

describe('the 3D district overlays the 2D thumbnail', () => {
  // drawRects is the continuous rule with three pixel steps, each bounded.
  // Let d = round(g/4) − g/4, |d| ≤ ½ px. The centring offset
  // (px − (w·g − 2·pad)) / 2 moves by +d, so the near edge moves by +d and the
  // far edge (offset + (x + s)·g − 2·pad) by d − 2d = −d. Floor (near) and ceil
  // (far) add less than 1 px each. Clamping to [0, px] only moves an edge toward
  // the continuous one, which lies inside [0, px] (near ≥ (px − (w − ½)·g) / 2 ≥ 0,
  // far ≤ (px + (w − ½)·g) / 2 ≤ px). So every edge is within ½ + 1 px.
  const TOL_PX = 0.5 + 1;
  const FLOAT = 1e-12;

  const summary = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', '..', '__fixtures__', 'block-612888-summary.json'), 'utf8'),
  ) as { value: number[] };
  const realSizes = txSatsToSizes(summary.value);

  const cases: [string, number[]][] = [
    ['wide (4 × 3)', [2, 2, 1, 1, 1, 1]],
    ['wide (5 × 4)', [3, 1, 1, 2, 1, 1]],
    ['square (4 × 4)', Array.from({ length: 16 }, () => 1)],
    ['tall (5 × 7)', [5, 2]],
    ['block 612,888 (47 × 50)', realSizes],
  ];

  it.each(cases)('%s', (_name, sizes) => {
    const layout = layoutFromSizes(sizes);
    const world = world3d(sizes);
    for (const px of [100, 576, 1024]) {
      const pix = drawRects(layout, px);
      expect(pix).toHaveLength(world.length);
      pix.forEach((p, i) => {
        expect(world[i].index).toBe(p.index);
        const w = unitEdges(world[i]);
        expect(Math.abs(p.x0 / px - w.x0)).toBeLessThanOrEqual(TOL_PX / px + FLOAT);
        expect(Math.abs(p.y0 / px - w.y0)).toBeLessThanOrEqual(TOL_PX / px + FLOAT);
        expect(Math.abs(p.x1 / px - w.x1)).toBeLessThanOrEqual(TOL_PX / px + FLOAT);
        expect(Math.abs(p.y1 / px - w.y1)).toBeLessThanOrEqual(TOL_PX / px + FLOAT);
      });
    }
  });
});
