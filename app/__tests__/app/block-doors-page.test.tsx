/**
 * @jest-environment jsdom
 */

/**
 * The whole block page with the Doors section present (flag on, one door,
 * the holder connected): still one `data-primary`, and the one orange button
 * is the hero's. Mocks as in block-holder-page.test.tsx.
 */

import { render, screen, within } from '@testing-library/react';

const HOLDER = 'bc1qfakeowner000000000000000000000000000001';

const mockWallet: { isConnected: boolean; walletAddress: string | null; signMessage: () => Promise<string> } = {
  isConnected: true,
  walletAddress: HOLDER,
  signMessage: async () => 'unused',
};
jest.mock('@/context/GlobalWalletContext', () => ({ useGlobalWallet: () => mockWallet }));
jest.mock('qrcode.react', () => ({ QRCodeSVG: () => null }));
jest.mock('next/dynamic', () => ({ __esModule: true, default: () => () => null }));
jest.mock('@/lib/block-events', () => {
  const { TextEncoder, TextDecoder } = jest.requireActual('util');
  Object.assign(globalThis, { TextEncoder, TextDecoder });
  return {
    ...jest.requireActual('@/lib/block-events'),
    listBlockEvents: async () => ({ format: 'bg-event/1', enabled: false, events: [] }),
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
jest.mock('@/app/(site)/block/[height]/block-tabs', () => () => null);

import BlockPage from '@/app/(site)/block/[height]/page';

const HEIGHT = 720143;
const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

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

// The holder as Bitcoin answered it (verified on the deed rule, checked 4 minutes ago). Since main's #339 the page's
// holder rule (holder-view.ts isHolderWallet) needs a live onChainOwner; a record-only owner is not the holder, so the
// owner part of the Doors section (the verify button) would not show.
const ownership = {
  onChainOwner: HOLDER,
  registeredOwner: HOLDER,
  inscriptionId: 'storedidfortest0i0',
  inSync: true,
  indeterminate: false,
  checkPending: false,
  deed: { verdict: 'canonical', canonicalId: 'storedidfortest0i0', checkedAt: new Date(NOW - 4 * 60_000).toISOString(), unreachableSince: null },
};

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  window.history.replaceState({}, '', `/block/${HEIGHT}?doors=1`);
  mockFetchBlockPageData.mockReset().mockResolvedValue({
    height: HEIGHT,
    claimed: true,
    label: null,
    ownership,
    objects: [],
    objectCount: 0,
    parcels: [],
    parcelCount: 0,
    experiences: [],
    experienceCount: 0,
    chain: null,
    market: null,
    degraded: false,
  });
  mockFetchBlockGuardian.mockReset().mockResolvedValue({ guardian: null, handle: null, degraded: false });
  global.fetch = jest.fn(async (input: unknown) => {
    if (String(input) !== `/api/v1/blocks/${HEIGHT}/doors`) throw new Error(`unexpected fetch ${String(input)}`);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          enabled: true,
          doors: [
            {
              id: 'door_test_0001',
              blockHeight: HEIGHT,
              parcelTxIndex: 3,
              label: 'Front gate',
              geometry: { posX: 0, posY: 0, posZ: 0, rotY: 0, widthM: 1.2, heightM: 2.2 },
              enabled: true,
              locked: true,
            },
          ],
        },
      }),
    } as Response;
  }) as unknown as typeof fetch;
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('with the Doors section on the page: one data-primary, and the one orange button is the hero', async () => {
  const { container } = render(await BlockPage({ params: Promise.resolve({ height: String(HEIGHT) }) }));
  const section = await screen.findByTestId('block-doors');
  expect(section.querySelector('[data-testid="door-card"]')).not.toBeNull();
  expect(await within(section).findByTestId('doors-verify')).not.toBeNull();
  expect(section.querySelector('[data-primary]')).toBeNull();

  expect(container.querySelectorAll('[data-primary]')).toHaveLength(1);
  const orange = [...container.querySelectorAll('a, button')].filter((el) => el.className.split(/\s+/).includes('bg-bitcoin'));
  expect(orange).toHaveLength(1);
  expect(orange[0].hasAttribute('data-primary')).toBe(true);
  expect(orange[0].closest('[data-testid="block-hero"]')).not.toBeNull();

  // The section sits below the hero.
  const hero = container.querySelector('[data-testid="block-hero"]')!;
  expect(hero.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
