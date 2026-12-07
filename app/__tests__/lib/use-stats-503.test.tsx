/**
 * @jest-environment jsdom
 */
/**
 * When GET /api/v1/stats answers 503 on outage, useStats
 * keeps `null` (so LiveStats and Footer show "—", never "0") or preserves SSR
 * initialStats rather than overwriting them with zeros.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useStats, type StatsData } from '@/hooks/useStats';

function Probe({ initial }: { initial?: StatsData | null }) {
  const s = useStats(60_000, initial ?? null);
  return <div data-testid="out">{s ? `${s.verifiedAgents}/${s.blocksVerified}` : '—'}</div>;
}

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

it('keeps null (placeholder "—") when /api/v1/stats returns 503 on cold start', async () => {
  global.fetch = jest.fn(async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Stats temporarily unavailable' }),
  })) as unknown as typeof fetch;

  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(<Probe />));
  await act(async () => {});
  expect(el.textContent).toBe('—');
  act(() => root.unmount());
  el.remove();
});

it('preserves SSR initialStats when /api/v1/stats returns 503 on refresh', async () => {
  global.fetch = jest.fn(async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Stats temporarily unavailable' }),
  })) as unknown as typeof fetch;

  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(<Probe initial={{ verifiedAgents: 9, blocksVerified: 17, genomesMinted: 8 }} />));
  await act(async () => {});
  expect(el.textContent).toBe('9/17');
  act(() => root.unmount());
  el.remove();
});
