/**
 * Pure scroll target calculation for pinning a parcel or opening the parcel
 * finder on `/block/<height>`. Zero DOM or React dependencies.
 */

/** Sticky site header clearance in px. */
export const TOP_CLEAR_PX = 80;

/** Bottom clearance in px on viewports >= 840 px wide. */
export const DESKTOP_BOTTOM_CLEAR_PX = 16;

/** Base bottom clearance in px on viewports < 840 px wide (phone sticky bars, before safe-area). */
export const PHONE_BOTTOM_CLEAR_PX = 152;

/** Viewport width in px where Hero switches from stacked phone layout to desktop columns. */
export const PHONE_LAYOUT_BREAKPOINT_PX = 840;

/** Extra vertical breathing room in px kept around the pinned tile when the group overflows. */
export const TILE_CLEAR_PAD_PX = 24;

const SCROLL_EPSILON_PX = 0.5;

export interface PinScrollInput {
  /** Art stage top edge in page coordinates (`stageRect.top + scrollY`). */
  readonly artTop: number;
  /** Pinned parcel tile top edge in page coordinates, or `null`/omitted when only the finder is open. */
  readonly tileTop?: number | null;
  /** Pinned parcel tile bottom edge in page coordinates, or `null`/omitted when only the finder is open. */
  readonly tileBottom?: number | null;
  /** Panel top edge in page coordinates (`panelRect.top + scrollY`). */
  readonly panelTop: number;
  /** Panel bottom edge in page coordinates (`panelRect.bottom + scrollY`). */
  readonly panelBottom: number;
  /** Viewport height (`window.innerHeight`). */
  readonly viewportHeight: number;
  /** Top clearance for the sticky header. */
  readonly topClear: number;
  /** Bottom clearance (16 px at >= 840 px wide; 152 px + safe-area below 840 px). */
  readonly bottomClear: number;
  /** Current document vertical scroll position (`window.scrollY`). */
  readonly scrollY: number;
}

function finalizeTarget(target: number, scrollY: number): number | null {
  const clamped = Math.max(0, target);
  if (Math.abs(clamped - scrollY) < SCROLL_EPSILON_PX) return null;
  return clamped;
}

/**
 * Compute the new `window.scrollY` needed to frame the art + panel group inside
 * `[topClear, viewportHeight - bottomClear]`, or `null` when no scroll is needed.
 */
export function computePinScroll({
  artTop,
  tileTop,
  tileBottom,
  panelTop,
  panelBottom,
  viewportHeight,
  topClear,
  bottomClear,
  scrollY,
}: PinScrollInput): number | null {
  if (
    !Number.isFinite(artTop) ||
    !Number.isFinite(panelTop) ||
    !Number.isFinite(panelBottom) ||
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(topClear) ||
    !Number.isFinite(bottomClear) ||
    !Number.isFinite(scrollY)
  ) {
    return null;
  }

  const winBottomOff = viewportHeight - bottomClear;
  const winHeight = winBottomOff - topClear;
  if (viewportHeight <= 0 || winHeight <= 0) return null;

  const groupTop = artTop;
  const groupBottom = Math.max(artTop, panelBottom);
  const winTop = scrollY + topClear;
  const winBottom = scrollY + winBottomOff;

  // Whole group already lies inside the clear window: do nothing.
  if (groupTop >= winTop && groupBottom <= winBottom) {
    return null;
  }

  // Whole group fits in the window: scroll by the smallest amount to bring it inside.
  if (groupBottom - groupTop <= winHeight) {
    const minS = groupBottom - winBottomOff;
    const maxS = groupTop - topClear;
    const target = Math.min(Math.max(scrollY, minS), maxS);
    return finalizeTarget(target, scrollY);
  }

  // Group does not fit in the window.
  const hasTile =
    typeof tileTop === 'number' &&
    typeof tileBottom === 'number' &&
    Number.isFinite(tileTop) &&
    Number.isFinite(tileBottom) &&
    tileBottom >= tileTop;

  if (!hasTile) {
    // Finder-only (no pinned parcel): bring the panel into the window without pushing its top past topClear.
    const panelMinS = panelBottom - winBottomOff;
    const panelMaxS = panelTop - topClear;
    if (panelMinS <= panelMaxS) {
      const target = Math.min(Math.max(scrollY, panelMinS), panelMaxS);
      return finalizeTarget(target, scrollY);
    }
    return finalizeTarget(panelMaxS, scrollY);
  }

  // Pinned parcel present: keep the pinned tile visible first with 24 px to spare.
  const tileHeight = tileBottom - tileTop;
  if (tileHeight >= winHeight) {
    return finalizeTarget(tileTop - topClear, scrollY);
  }

  const pad = Math.min(TILE_CLEAR_PAD_PX, (winHeight - tileHeight) / 2);
  const tileMinS = tileBottom - (winBottomOff - pad);
  const tileMaxS = tileTop - (topClear + pad);

  let target = Math.min(Math.max(scrollY, tileMinS), tileMaxS);

  // If the panel still extends below the window, scroll further only as far as the tile allows.
  const panelNeedS = panelBottom - winBottomOff;
  if (panelNeedS > target) {
    target = Math.min(panelNeedS, tileMaxS);
  }

  return finalizeTarget(target, scrollY);
}
