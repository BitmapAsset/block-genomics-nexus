/**
 * lib/parcel-geometry: a parcel's (x, z) is its centre, so every overlay reads
 * edges and corners through these helpers. Before the parity fix nine overlays
 * read (x, z) as the north-west corner and sat half a parcel off.
 */

import fs from 'fs';
import path from 'path';
import { layoutFromSizes, worldRects } from '@/lib/bitmap-layout';
import {
  footprintBounds, parcelAtPoint, parcelEdges, pickerRect, pickerView, showcaseParcel,
  WALK_STANDOFF, walkForward, walkTeleportTarget,
} from '@/lib/parcel-geometry';

const BLOCK_SIZE = 20;

describe('parcelEdges', () => {
  it('derives the edges from a centre rectangle', () => {
    expect(parcelEdges({ x: 1, z: -2, width: 4, depth: 6 })).toEqual({ minX: -1, maxX: 3, minZ: -5, maxZ: 1 });
  });

  it('round-trips with worldRects: the hand-computed block starts at the north-west corner', () => {
    // Sides 3,1,1,2,1,1 (see parcel-parity.test.ts): grid = 20 / 4.5 = 40/9.
    const rects = worldRects(layoutFromSizes([3, 1, 1, 2, 1, 1]), BLOCK_SIZE);
    const e0 = parcelEdges(rects[0]);
    expect(e0.minX).toBeCloseTo(-10, 9);
    expect(e0.minZ).toBeCloseTo(-10, 9);
    expect(e0.maxX).toBeCloseTo(-10 + 2.5 * 40 / 9, 9);
    // Transaction 3, the 2 × 2 at (3, 1): x from 3g to 4.5g, z from g to 2.5g.
    const e3 = parcelEdges(rects[3]);
    expect(e3.minX).toBeCloseTo(-10 + 3 * 40 / 9, 9);
    expect(e3.maxX).toBeCloseTo(-10 + 4.5 * 40 / 9, 9);
    expect(e3.minZ).toBeCloseTo(-10 + 40 / 9, 9);
    expect(e3.maxZ).toBeCloseTo(-10 + 2.5 * 40 / 9, 9);
  });

  it('footprintBounds spans the outermost edges', () => {
    const b = footprintBounds([{ x: 0, z: 0, width: 2, depth: 2 }, { x: 5, z: 3, width: 2, depth: 4 }]);
    expect(b).toEqual({ minX: -1, minZ: -1, maxX: 6, maxZ: 5, w: 7, h: 6 });
  });
});

describe('estate picker: what is drawn is what is hit', () => {
  const parcels = worldRects(layoutFromSizes([3, 1, 1, 2, 1, 1]), BLOCK_SIZE).map(r => ({ ...r, txIndex: r.index }));
  const bounds = footprintBounds(parcels);
  const views = [
    pickerView(bounds, 400, 300, 1, { x: 0, y: 0 }),
    pickerView(bounds, 320, 640, 2.5, { x: -40, y: 15 }),
  ];

  it.each(views.map((v, i) => [i, v] as const))('view %i: the centre of each drawn rectangle hits that parcel', (_i, v) => {
    for (const p of parcels) {
      const { px, py, pw, ph } = pickerRect(p, bounds, v);
      expect(pw).toBeCloseTo(p.width * v.scale, 9);
      expect(parcelAtPoint(parcels, bounds, v, px + pw / 2, py + ph / 2)).toBe(p);
    }
  });

  it('a point in the street between two parcels hits nothing', () => {
    const v = views[0];
    const a = pickerRect(parcels[1], bounds, v); // (3,0) 1 × 1
    const b = pickerRect(parcels[2], bounds, v); // (4,0) 1 × 1
    const gapX = (a.px + a.pw + b.px) / 2;
    expect(gapX).toBeGreaterThan(a.px + a.pw);
    expect(gapX).toBeLessThan(b.px);
    expect(parcelAtPoint(parcels, bounds, v, gapX, a.py + a.ph / 2)).toBeNull();
  });

  it('the fitted rectangles stay inside the canvas at zoom 1 with no pan', () => {
    const v = views[0];
    for (const p of parcels) {
      const { px, py, pw, ph } = pickerRect(p, bounds, v);
      expect(px).toBeGreaterThanOrEqual(0);
      expect(py).toBeGreaterThanOrEqual(0);
      expect(px + pw).toBeLessThanOrEqual(400 + 1e-9);
      expect(py + ph).toBeLessThanOrEqual(300 + 1e-9);
    }
  });
});

describe('walk teleport', () => {
  const p = { x: 2, z: 3, width: 1.2, depth: 0.8 };

  it('lands centred on the north edge, the standoff outside it', () => {
    const t = walkTeleportTarget(p);
    expect(t.x).toBe(2);
    expect(t.z).toBeCloseTo(3 - 0.4 - WALK_STANDOFF, 12);
    expect(t.z).toBeLessThan(parcelEdges(p).minZ);
  });

  it('faces +z, into the parcel (forward = (−sin yaw, 0, −cos yaw))', () => {
    const { yaw, z } = walkTeleportTarget(p);
    const f = walkForward(yaw);
    expect(f.z).toBeCloseTo(1, 12);
    expect(f.x).toBeCloseTo(0, 12);
    expect(Math.sign(p.z - z)).toBe(Math.sign(f.z));
  });
});

describe('showcase input', () => {
  it('passes the min corner, so a building centred on x + width / 2 sits on the parcel centre', () => {
    const p = { x: 2, z: 3, width: 1.2, depth: 0.8, txIndex: 7, bytes: 250, isCoinbase: false };
    const s = showcaseParcel(p);
    expect(s).toEqual({ ...p, x: 1.4, z: 2.6 });
    expect(s.x + s.width / 2).toBeCloseTo(p.x, 12);
    expect(s.z + s.depth / 2).toBeCloseTo(p.z, 12);
  });
});

describe('ParcelView uses these helpers (source guard)', () => {
  const SRC = fs.readFileSync(
    path.join(__dirname, '..', '..', 'src', 'components', 'nexus', 'ParcelView.tsx'),
    'utf8',
  );

  it('picker draw and hit test go through one rectangle rule', () => {
    expect(SRC).toContain('const { px, py, pw, ph } = pickerRect(p, bounds, view);');
    expect(SRC).toContain('return parcelAtPoint(allParcels, bounds, view, mx, my);');
  });

  it('teleport and showcase use the helpers; no overlay treats x as a corner', () => {
    expect(SRC).toContain('const target = walkTeleportTarget(teleportTo);');
    expect(SRC).toContain('showcaseParcel({ txIndex: p.txIndex, x: p.x, z: p.z');
    expect(SRC).not.toMatch(/p\.x \+ p\.width(?! \/ 2)/);
    expect(SRC).not.toMatch(/minX: p\.x,/);
  });
});
