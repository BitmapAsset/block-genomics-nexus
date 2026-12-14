/**
 * @jest-environment jsdom
 */

import { render, waitFor, within } from '@testing-library/react';
import { useStats, __resetStatsCache, type StatsData } from '@/hooks/useStats';

function StatsProbe({
  onRender,
  initial = null,
  refreshInterval = 60_000,
}: {
  onRender: (value: StatsData | null) => void;
  initial?: StatsData | null;
  refreshInterval?: number;
}) {
  const stats = useStats(refreshInterval, initial);
  onRender(stats);
  return <span data-testid="agents">{stats ? stats.verifiedAgents : 'none'}</span>;
}

const originalFetch = global.fetch;

beforeEach(() => {
  __resetStatsCache();
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('useStats', () => {
  it('returns the initial value on first render even when the module cache is already populated', async () => {
    const liveStats: StatsData = { verifiedAgents: 42, blocksVerified: 120, genomesMinted: 38 };
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => liveStats,
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    // First mount populates the module-level cache (e.g. LandingFooter).
    const firstRenders: Array<StatsData | null> = [];
    const first = render(<StatsProbe onRender={(v) => firstRenders.push(v)} />);

    expect(firstRenders[0]).toBeNull();
    await waitFor(() => {
      expect(within(first.container).getByTestId('agents').textContent).toBe('42');
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second mount without initial stats (e.g. LiveStats) must still start with
    // null to match SSR HTML, then apply the cached stats in its effect.
    const secondRenders: Array<StatsData | null> = [];
    const second = render(<StatsProbe onRender={(v) => secondRenders.push(v)} />);

    expect(secondRenders[0]).toBeNull();
    expect(secondRenders[secondRenders.length - 1]).toEqual(liveStats);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Mount with server-rendered initial stats must start with initial on first render.
    const serverStats: StatsData = { verifiedAgents: 10, blocksVerified: 20, genomesMinted: 10 };
    const thirdRenders: Array<StatsData | null> = [];
    const third = render(
      <StatsProbe initial={serverStats} onRender={(v) => thirdRenders.push(v)} />,
    );

    expect(thirdRenders[0]).toEqual(serverStats);
    expect(thirdRenders[thirdRenders.length - 1]).toEqual(liveStats);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    first.unmount();
    second.unmount();
    third.unmount();
  });
});
