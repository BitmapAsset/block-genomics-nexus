/**
 * Geometry the 3D block view derives from a parcel's footprint. A parcel's
 * (x, z) is the CENTRE of its rectangle (`worldRects` in lib/bitmap-layout);
 * +x is east, +z is south, and the district's north-west corner is at
 * (−span/2, −span/2). Every overlay that needs edges or corners reads them
 * here, so none of them can take (x, z) for a corner again.
 */

export interface Footprint { x: number; z: number; width: number; depth: number }
export interface Edges { minX: number; maxX: number; minZ: number; maxZ: number }

/** A parcel's footprint edges in world units. */
export function parcelEdges(p: Footprint): Edges {
  return { minX: p.x - p.width / 2, maxX: p.x + p.width / 2, minZ: p.z - p.depth / 2, maxZ: p.z + p.depth / 2 };
}

/** The bounding box of all footprints, with its width `w` and depth `h`. */
export function footprintBounds(parcels: readonly Footprint[]): Edges & { w: number; h: number } {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const p of parcels) {
    const e = parcelEdges(p);
    if (e.minX < minX) minX = e.minX;
    if (e.minZ < minZ) minZ = e.minZ;
    if (e.maxX > maxX) maxX = e.maxX;
    if (e.maxZ > maxZ) maxZ = e.maxZ;
  }
  return { minX, minZ, maxX, maxZ, w: maxX - minX, h: maxZ - minZ };
}

/** The estate picker's fit of the bounds into a `cw` × `ch` canvas, with zoom and pan. */
export interface PickerView { scale: number; offsetX: number; offsetY: number }

export function pickerView(
  bounds: { w: number; h: number }, cw: number, ch: number, zoom: number, pan: { x: number; y: number },
): PickerView {
  const scale = Math.min(cw / bounds.w, ch / bounds.h) * 0.92 * zoom;
  return { scale, offsetX: (cw - bounds.w * scale) / 2 + pan.x, offsetY: (ch - bounds.h * scale) / 2 + pan.y };
}

/** A parcel's rectangle on the estate picker canvas (top-left px, py; size pw, ph). */
export function pickerRect(p: Footprint, bounds: { minX: number; minZ: number }, v: PickerView) {
  const e = parcelEdges(p);
  return {
    px: (e.minX - bounds.minX) * v.scale + v.offsetX,
    py: (e.minZ - bounds.minZ) * v.scale + v.offsetY,
    pw: p.width * v.scale,
    ph: p.depth * v.scale,
  };
}

/** The parcel under canvas point (mx, my), topmost (last drawn) first; null when none. */
export function parcelAtPoint<T extends Footprint>(
  parcels: readonly T[], bounds: { minX: number; minZ: number }, v: PickerView, mx: number, my: number,
): T | null {
  for (let i = parcels.length - 1; i >= 0; i--) {
    const { px, py, pw, ph } = pickerRect(parcels[i], bounds, v);
    if (mx >= px && mx <= px + pw && my >= py && my <= py + ph) return parcels[i];
  }
  return null;
}

/** World units a walker stands off a parcel's north (−z) edge when it spawns or warps there. */
export const WALK_STANDOFF = 0.03;

/**
 * Where a warp to parcel `p` lands: centred on its north edge, `WALK_STANDOFF`
 * outside it, facing the parcel's centre. Yaw follows the walker's convention,
 * forward = (−sin yaw, 0, −cos yaw), so facing +z (south, into the parcel) is π.
 */
export function walkTeleportTarget(p: Footprint): { x: number; z: number; yaw: number } {
  const x = p.x;
  const z = p.z - p.depth / 2 - WALK_STANDOFF;
  return { x, z, yaw: Math.atan2(-(p.x - x), -(p.z - z)) };
}

/** The walker's forward direction for a yaw (see `walkTeleportTarget`). */
export function walkForward(yaw: number): { x: number; z: number } {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

/**
 * A parcel as the showcase city takes it: (x, z) is the MIN corner
 * (ShowcaseCity's createBuilding centres a building on x + width / 2).
 */
export function showcaseParcel<T extends Footprint>(p: T): T {
  return { ...p, x: p.x - p.width / 2, z: p.z - p.depth / 2 };
}
