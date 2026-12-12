/**
 * Unit tests for `computePinScroll`: framing the block art + parcel panel group
 * inside `[topClear, viewportHeight - bottomClear]` across desktop, phone,
 * overflow, and finder-only cases.
 */

import {
  DESKTOP_BOTTOM_CLEAR_PX,
  PHONE_BOTTOM_CLEAR_PX,
  TILE_CLEAR_PAD_PX,
  TOP_CLEAR_PX,
  computePinScroll,
} from '@/app/(site)/block/[height]/parcel-scroll';

describe('computePinScroll', () => {
  it('returns null when the whole art + panel group is already inside the clear window', () => {
    expect(
      computePinScroll({
        artTop: 120,
        tileTop: 150,
        tileBottom: 200,
        panelTop: 500,
        panelBottom: 680,
        viewportHeight: 900,
        topClear: TOP_CLEAR_PX,
        bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
        scrollY: 0,
      }),
    ).toBeNull();

    expect(
      computePinScroll({
        artTop: 500,
        tileTop: 540,
        tileBottom: 580,
        panelTop: 870,
        panelBottom: 1030,
        viewportHeight: 800,
        topClear: TOP_CLEAR_PX,
        bottomClear: PHONE_BOTTOM_CLEAR_PX,
        scrollY: 400,
      }),
    ).toBeNull();
  });

  it('desktop 1280x900: scrolls well under 152 px and keeps art top at or below topClear', () => {
    // Art top 182, art 576 px tall (bottom 758), panel 12 px below art (top 770) and 190 px tall (bottom 960).
    const next = computePinScroll({
      artTop: 182,
      tileTop: 220,
      tileBottom: 260,
      panelTop: 770,
      panelBottom: 960,
      viewportHeight: 900,
      topClear: TOP_CLEAR_PX,
      bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
      scrollY: 0,
    });

    expect(next).toBe(76);
    expect(next!).toBeLessThan(152);
    expect(182 - next!).toBeGreaterThanOrEqual(TOP_CLEAR_PX);
    expect(960 - next!).toBeLessThanOrEqual(900 - DESKTOP_BOTTOM_CLEAR_PX);
  });

  it('desktop 1280x900 after finder jump (N1): scrolls back up so art and card are both inside the window', () => {
    // Page scrolled down to 422 while browsing the finder (tile at 182 - 422 = -240 px).
    const next = computePinScroll({
      artTop: 182,
      tileTop: 182,
      tileBottom: 235,
      panelTop: 770,
      panelBottom: 960,
      viewportHeight: 900,
      topClear: TOP_CLEAR_PX,
      bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
      scrollY: 422,
    });

    expect(next).toBe(102);
    expect(182 - next!).toBe(TOP_CLEAR_PX);
    expect(960 - next!).toBeLessThanOrEqual(900 - DESKTOP_BOTTOM_CLEAR_PX);
  });

  it('phone 360x800: frames a fitting group fully inside the 800 - 80 - 152 window', () => {
    const windowBottom = 800 - PHONE_BOTTOM_CLEAR_PX; // 648; window height = 568 px
    // 360 px art + 12 px gap + 180 px card = 552 px group <= 568 px window.
    const artTop = 520;
    const panelBottom = artTop + 552; // 1072
    const next = computePinScroll({
      artTop,
      tileTop: 640,
      tileBottom: 680,
      panelTop: 892,
      panelBottom,
      viewportHeight: 800,
      topClear: TOP_CLEAR_PX,
      bottomClear: PHONE_BOTTOM_CLEAR_PX,
      scrollY: 400,
    });

    expect(next).toBe(424);
    expect(artTop - next!).toBeGreaterThanOrEqual(TOP_CLEAR_PX);
    expect(panelBottom - next!).toBeLessThanOrEqual(windowBottom);
  });

  it('phone 360x800 with a 580 px group (12 px taller than 568 px window): keeps the tile safe and uncovers the card', () => {
    const windowBottom = 800 - PHONE_BOTTOM_CLEAR_PX; // 648; window height = 568 px < 580 px
    const artTop = 490;
    const panelTop = 874;
    const panelBottom = artTop + 580; // 1070

    // Mid-art tile has headroom: card bottom lands right at 648 while tile stays well inside with 24+ px to spare.
    const midNext = computePinScroll({
      artTop,
      tileTop: 650,
      tileBottom: 690,
      panelTop,
      panelBottom,
      viewportHeight: 800,
      topClear: TOP_CLEAR_PX,
      bottomClear: PHONE_BOTTOM_CLEAR_PX,
      scrollY: 400,
    });
    expect(midNext).toBe(422);
    expect(650 - midNext!).toBeGreaterThanOrEqual(TOP_CLEAR_PX + TILE_CLEAR_PAD_PX);
    expect(690 - midNext!).toBeLessThanOrEqual(windowBottom - TILE_CLEAR_PAD_PX);
    expect(panelBottom - midNext!).toBeLessThanOrEqual(windowBottom);

    // Top-edge tile limits downward scroll so the tile keeps its 24 px top clearance.
    const topNext = computePinScroll({
      artTop,
      tileTop: 500,
      tileBottom: 530,
      panelTop,
      panelBottom,
      viewportHeight: 800,
      topClear: TOP_CLEAR_PX,
      bottomClear: PHONE_BOTTOM_CLEAR_PX,
      scrollY: 400,
    });
    expect(topNext).toBe(396);
    expect(500 - topNext!).toBe(TOP_CLEAR_PX + TILE_CLEAR_PAD_PX);
  });

  it('group taller than the window: keeps the pinned tile inside with 24 px to spare', () => {
    // Window height = 500 - 80 - 16 = 404 px; group height = 960 - 182 = 778 px.
    const windowBottom = 500 - DESKTOP_BOTTOM_CLEAR_PX; // 484

    // Tile near top of art: scrolls down only as far as the tile's 24 px top pad allows.
    const nearTop = computePinScroll({
      artTop: 182,
      tileTop: 260,
      tileBottom: 300,
      panelTop: 770,
      panelBottom: 960,
      viewportHeight: 500,
      topClear: TOP_CLEAR_PX,
      bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
      scrollY: 0,
    });
    expect(nearTop).toBe(156);
    expect(260 - nearTop!).toBe(TOP_CLEAR_PX + TILE_CLEAR_PAD_PX);
    expect(300 - nearTop!).toBeLessThanOrEqual(windowBottom - TILE_CLEAR_PAD_PX);

    // Tile near bottom of art: scrolls far enough to show the panel while keeping the tile inside with 24+ px to spare.
    const nearBottom = computePinScroll({
      artTop: 182,
      tileTop: 650,
      tileBottom: 690,
      panelTop: 770,
      panelBottom: 960,
      viewportHeight: 500,
      topClear: TOP_CLEAR_PX,
      bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
      scrollY: 0,
    });
    expect(nearBottom).toBe(476);
    expect(650 - nearBottom!).toBeGreaterThanOrEqual(TOP_CLEAR_PX + TILE_CLEAR_PAD_PX);
    expect(690 - nearBottom!).toBeLessThanOrEqual(windowBottom - TILE_CLEAR_PAD_PX);
    expect(960 - nearBottom!).toBe(windowBottom);

    // Tile scrolled above the window (e.g. finder jump on a short screen): scrolls up so tile sits at topClear + 24.
    const scrolledPast = computePinScroll({
      artTop: 182,
      tileTop: 260,
      tileBottom: 300,
      panelTop: 770,
      panelBottom: 960,
      viewportHeight: 500,
      topClear: TOP_CLEAR_PX,
      bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
      scrollY: 500,
    });
    expect(scrolledPast).toBe(156);
    expect(260 - scrolledPast!).toBe(TOP_CLEAR_PX + TILE_CLEAR_PAD_PX);
  });

  it('finder-only case: brings the panel into the window and never scrolls past the panel top', () => {
    // Finder fits in desktop window (panel height 450 <= 804), though art + finder (1038) overflows.
    const fitsDesktop = computePinScroll({
      artTop: 182,
      tileTop: null,
      tileBottom: null,
      panelTop: 770,
      panelBottom: 1220,
      viewportHeight: 900,
      topClear: TOP_CLEAR_PX,
      bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
      scrollY: 0,
    });
    expect(fitsDesktop).toBe(336);
    expect(770 - fitsDesktop!).toBeGreaterThanOrEqual(TOP_CLEAR_PX);
    expect(1220 - fitsDesktop!).toBeLessThanOrEqual(900 - DESKTOP_BOTTOM_CLEAR_PX);

    // Finder itself is taller than the window (530 > 404): brings panelTop to topClear and stops.
    const tallerThanWindow = computePinScroll({
      artTop: 182,
      panelTop: 770,
      panelBottom: 1300,
      viewportHeight: 500,
      topClear: TOP_CLEAR_PX,
      bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
      scrollY: 0,
    });
    expect(tallerThanWindow).toBe(690);
    expect(770 - tallerThanWindow!).toBe(TOP_CLEAR_PX);

    // Finder already inside the window: no scroll.
    expect(
      computePinScroll({
        artTop: 182,
        panelTop: 770,
        panelBottom: 1220,
        viewportHeight: 900,
        topClear: TOP_CLEAR_PX,
        bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
        scrollY: 400,
      }),
    ).toBeNull();
  });

  it('clamps scroll targets at 0 and returns null for degenerate viewports', () => {
    expect(
      computePinScroll({
        artTop: 20,
        tileTop: 30,
        tileBottom: 60,
        panelTop: 608,
        panelBottom: 700,
        viewportHeight: 900,
        topClear: TOP_CLEAR_PX,
        bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
        scrollY: 0,
      }),
    ).toBeNull();

    expect(
      computePinScroll({
        artTop: 20,
        tileTop: 30,
        tileBottom: 60,
        panelTop: 608,
        panelBottom: 700,
        viewportHeight: 900,
        topClear: TOP_CLEAR_PX,
        bottomClear: DESKTOP_BOTTOM_CLEAR_PX,
        scrollY: 120,
      }),
    ).toBe(0);

    expect(
      computePinScroll({
        artTop: 182,
        panelTop: 770,
        panelBottom: 960,
        viewportHeight: 200,
        topClear: TOP_CLEAR_PX,
        bottomClear: PHONE_BOTTOM_CLEAR_PX,
        scrollY: 0,
      }),
    ).toBeNull();
  });
});
