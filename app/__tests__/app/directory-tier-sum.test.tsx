/**
 * @jest-environment jsdom
 */
/** Rendered directory tier filters: every tier button on /directory matches its exact bucket and sums to All. Made-up data. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';

jest.mock('next/link', () => {
  const Link = ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  );
  return { __esModule: true, default: Link };
});
jest.mock('@/components/BitmapBlocksBg', () => ({ __esModule: true, default: () => null }));

import DirectoryPage from '@/app/(site)/directory/page';

const USERS = [1, 2, 3, 0, null, 7].map((t, i) => ({
  handle: `test_agent_${i}`,
  resolvedTier: t,
  anchorBlock: 100 + i,
}));

it('renders exact counts for Tier 1, Tier 2, Tier 3, No tier, and clamps odd values', async () => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  global.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, data: { users: USERS, total: USERS.length } }),
  })) as unknown as typeof fetch;
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(<DirectoryPage />));

  const text = el.textContent ?? '';
  const n = (label: string) => Number(new RegExp(`${label}\\((\\d+)\\)`).exec(text)?.[1] ?? NaN);
  expect(n('All')).toBe(6);
  expect(n('Tier 1')).toBe(1);
  expect(n('Tier 2')).toBe(1);
  expect(n('Tier 3')).toBe(1);
  expect(n('No tier')).toBe(3);
  expect(n('Tier 1') + n('Tier 2') + n('Tier 3') + n('No tier')).toBe(n('All'));
  expect(text).toContain('No current tier');
  expect(text).not.toContain('Unverified');
  // Odd value 7 must clamp to tier 0 ('No current tier'), so 'Delegated' appears only once (for tier 3).
  expect(text.match(/Delegated/g)?.length ?? 0).toBe(1);
  const noTierBtn = Array.from(el.querySelectorAll('button')).find((b) =>
    (b.textContent ?? '').includes('No tier('),
  );
  expect(noTierBtn).toBeTruthy();
  await act(async () => {
    noTierBtn!.click();
  });
  expect(el.querySelectorAll('a[href^="/agent/"]').length).toBe(n('No tier'));
  act(() => root.unmount());
  el.remove();
});
