/**
 * @jest-environment jsdom
 */

import { act, render, waitFor, within } from '@testing-library/react';
import { useBlockHeight, __resetBlockHeightCache } from '@/hooks/useBlockHeight';

function HeightProbe({
  onRender,
  refreshInterval = 60_000,
}: {
  onRender: (value: number | null) => void;
  refreshInterval?: number;
}) {
  const height = useBlockHeight(refreshInterval);
  onRender(height);
  return <span data-testid="height">{height ?? 'fallback'}</span>;
}

const originalFetch = global.fetch;

beforeEach(() => {
  __resetBlockHeightCache();
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('useBlockHeight', () => {
  it('returns null on first render even when the module cache already holds a height', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => 890123,
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    // First mount populates the module-level cache from mempool.space.
    const firstRenders: Array<number | null> = [];
    const first = render(<HeightProbe onRender={(v) => firstRenders.push(v)} />);

    expect(firstRenders[0]).toBeNull();
    await waitFor(() => {
      expect(within(first.container).getByTestId('height').textContent).toBe('890123');
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second mount hydrates after the cache is warm: its first render must still
    // return null to match SSR HTML, then its effect applies the cached height
    // immediately without issuing another fetch.
    const secondRenders: Array<number | null> = [];
    const second = render(<HeightProbe onRender={(v) => secondRenders.push(v)} />);

    expect(secondRenders[0]).toBeNull();
    expect(secondRenders[secondRenders.length - 1]).toBe(890123);
    expect(within(second.container).getByTestId('height').textContent).toBe('890123');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    first.unmount();
    second.unmount();
  });

  it('deduplicates concurrent fetches across simultaneously mounted consumers', async () => {
    let resolveJson!: (value: number) => void;
    const jsonPromise = new Promise<number>((resolve) => {
      resolveJson = resolve;
    });
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: () => jsonPromise,
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const rendersA: Array<number | null> = [];
    const rendersB: Array<number | null> = [];

    const tree = render(
      <>
        <HeightProbe onRender={(v) => rendersA.push(v)} />
        <HeightProbe onRender={(v) => rendersB.push(v)} />
      </>,
    );

    expect(rendersA[0]).toBeNull();
    expect(rendersB[0]).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveJson(890456);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(rendersA[rendersA.length - 1]).toBe(890456);
      expect(rendersB[rendersB.length - 1]).toBe(890456);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    tree.unmount();
  });
});
