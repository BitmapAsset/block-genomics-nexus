/**
 * @jest-environment jsdom
 */

/**
 * The block page's World tab and cards grid:
 * - World tab always renders the builds list and parcels on record, even when
 *   the event store is off/empty (Activity is for signed events only).
 * - World tab badge equals what the panel lists (objectCount + parcelCount).
 * - Cards grid switches to two columns at 840 px and three at 1200 px.
 */

import { render } from '@testing-library/react';

const HEIGHT = 720143;

jest.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/block/720143',
  useRouter: () => ({ refresh: jest.fn() }),
}));
jest.mock('@/context/GlobalWalletContext', () => ({ useGlobalWallet: () => ({ isConnected: false, walletAddress: null }) }));
jest.mock('qrcode.react', () => ({ QRCodeSVG: () => null }));
jest.mock('next/dynamic', () => ({ __esModule: true, default: () => () => null }));

const mockListBlockEvents = jest.fn();
jest.mock('@/lib/block-events', () => {
  const { TextEncoder, TextDecoder } = jest.requireActual('util');
  Object.assign(globalThis, { TextEncoder, TextDecoder });
  return {
    ...jest.requireActual('@/lib/block-events'),
    listBlockEvents: (...a: unknown[]) => mockListBlockEvents(...a),
  };
});
jest.mock('@/lib/block-summary', () => ({ getTipHeight: async () => 972_600, isAboveTip: async () => false }));

const mockFetchBlockPageData = jest.fn();
jest.mock('@/lib/blockPageData', () => ({
  ...jest.requireActual('@/lib/blockPageData'),
  fetchBlockPageData: (...a: unknown[]) => mockFetchBlockPageData(...(a as [])),
}));
const mockFetchBlockGuardian = jest.fn();
jest.mock('@/lib/blockGuardian', () => {
  const { TextEncoder, TextDecoder } = jest.requireActual('util');
  Object.assign(globalThis, { TextEncoder, TextDecoder });
  return {
    ...jest.requireActual('@/lib/blockGuardian'),
    fetchBlockGuardian: (...a: unknown[]) => mockFetchBlockGuardian(...(a as [])),
  };
});
jest.mock('@/app/(site)/block/[height]/copy-button', () => () => null);
jest.mock('@/app/(site)/block/[height]/deed-recheck', () => () => null);

import BlockPage from '@/app/(site)/block/[height]/page';
import type { BlockObjectSummary, BlockPageData, ParcelSummary } from '@/lib/blockPageData';

type Entry = { isIntersecting: boolean; intersectionRatio: number; boundingClientRect: { top: number; bottom: number }; target: Element };
beforeAll(() => {
  (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    constructor(private cb: (e: Entry[]) => void) {}
    observe(el: Element) {
      this.cb([{ isIntersecting: true, intersectionRatio: 1, boundingClientRect: { top: 400, bottom: 454 }, target: el }]);
    }
    unobserve() {}
    disconnect() {}
  };
});

function makeObjects(count: number): BlockObjectSummary[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `obj-${i + 1}`,
    objectType: 'prefab',
    name: `Build ${i + 1}`,
    createdAt: `2026-02-17T00:${String(i).padStart(2, '0')}:00.000Z`,
    creator: { address: 'bc1pcreator0000000000000000000000000000000001', handle: 'builder01', displayName: 'Builder One' },
  }));
}

function makeParcels(indices: number[]): ParcelSummary[] {
  return indices.map((txIndex) => ({
    txIndex,
    owner: { address: `bc1pparcel000000000000000000000000000000000${txIndex}`, handle: `holder${txIndex}`, displayName: null },
  }));
}

function pageData(over: Partial<BlockPageData> = {}): BlockPageData {
  return {
    height: HEIGHT,
    claimed: true,
    label: null,
    ownership: { onChainOwner: null, registeredOwner: null, inscriptionId: null, inSync: false, indeterminate: true, checkPending: false },
    objects: [],
    objectCount: 0,
    parcels: [],
    parcelCount: 0,
    experiences: [],
    experienceCount: 0,
    chain: null,
    market: null,
    degraded: false,
    ...over,
  };
}

const renderPage = async () => render(await BlockPage({ params: Promise.resolve({ height: String(HEIGHT) }) }));

beforeEach(() => {
  mockListBlockEvents.mockReset().mockResolvedValue({ format: 'bg-event/1', enabled: false, events: [] });
  mockFetchBlockGuardian.mockReset().mockResolvedValue({ guardian: null, handle: null, degraded: false });
  mockFetchBlockPageData.mockReset().mockResolvedValue(pageData());
});

describe('World tab badge and body parity', () => {
  it('61 objects / 0 parcels (events off): badge is 61, World tab lists builds, Activity stays empty', async () => {
    mockFetchBlockPageData.mockResolvedValue(pageData({ objects: makeObjects(24), objectCount: 61, parcels: [], parcelCount: 0 }));
    const { container } = await renderPage();

    const tab = container.querySelector('#tab-world')!;
    const badge = tab.querySelector('span:not([aria-hidden])');
    expect(badge?.textContent).toBe('61');

    const panel = container.querySelector('#panel-world')!;
    expect(panel.textContent).toContain('Built on this block');
    expect(panel.textContent).toContain('Build 1');
    expect(panel.textContent).toContain('Showing 24 of 61.');
    expect(panel.textContent).toContain('See them all in the world');
    expect(panel.textContent).not.toContain('are listed here once there are any');
    expect(panel.textContent).not.toContain('Parcels');

    const activity = container.querySelector('[data-testid="block-activity"]')!;
    expect(activity.textContent).toContain('Nothing has happened here yet');
    expect(activity.textContent).not.toContain('Built here');
    expect(activity.textContent).not.toContain('Build 1');
  });

  it('0 objects / 3 parcels: badge is 3 and World tab lists the 3 parcels', async () => {
    mockFetchBlockPageData.mockResolvedValue(pageData({ objects: [], objectCount: 0, parcels: makeParcels([1, 2, 7]), parcelCount: 3 }));
    const { container } = await renderPage();

    const tab = container.querySelector('#tab-world')!;
    const badge = tab.querySelector('span:not([aria-hidden])');
    expect(badge?.textContent).toBe('3');

    const panel = container.querySelector('#panel-world')!;
    expect(panel.textContent).toContain('Parcels');
    expect(panel.textContent).toContain('#1');
    expect(panel.textContent).toContain('#2');
    expect(panel.textContent).toContain('#7');
    expect(panel.textContent).not.toContain('Built on this block');
    expect(panel.textContent).not.toContain('are listed here once there are any');
  });

  it('61 objects / 3 parcels: badge is 64 and World tab lists both sections', async () => {
    mockFetchBlockPageData.mockResolvedValue(
      pageData({ objects: makeObjects(24), objectCount: 61, parcels: makeParcels([1, 2, 7]), parcelCount: 3 }),
    );
    const { container } = await renderPage();

    const badge = container.querySelector('#tab-world span:not([aria-hidden])');
    expect(badge?.textContent).toBe('64');

    const panel = container.querySelector('#panel-world')!;
    expect(panel.textContent).toContain('Built on this block');
    expect(panel.textContent).toContain('Parcels');
  });

  it('0 objects / 0 parcels: no badge and empty-state copy', async () => {
    const { container } = await renderPage();

    const tab = container.querySelector('#tab-world')!;
    expect(tab.querySelector('span:not([aria-hidden])')).toBeNull();
    expect(tab.textContent).toBe('World');

    const panel = container.querySelector('#panel-world')!;
    expect(panel.textContent).toContain(`Builds and parcels on record for ${HEIGHT}.bitmap are listed here once there are any.`);
  });
});

describe('block cards responsive grid', () => {
  it('switches to two columns at 840 px and three at 1200 px', async () => {
    const { container } = await renderPage();
    const cards = container.querySelector('[data-testid="block-cards"]')!;
    expect(cards.className).toContain('min-[840px]:grid-cols-2');
    expect(cards.className).toContain('min-[1200px]:grid-cols-3');
  });
});
