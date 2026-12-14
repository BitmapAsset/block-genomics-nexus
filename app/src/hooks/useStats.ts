'use client';

import { useEffect, useState } from 'react';

/**
 * Shared stats fetcher — deduplicates /api/v1/stats calls.
 *
 * Both Footer and LiveStats independently fetch the same endpoint.
 * This hook uses a module-level cache (same pattern as useBlockHeight)
 * so only one request is made per stale window.
 */

export interface StatsData {
  verifiedAgents: number;
  blocksVerified: number;
  genomesMinted: number;
}

interface CacheEntry {
  data: StatsData | null;
  ts: number;
  promise: Promise<StatsData | null> | null;
}

const cache: CacheEntry = { data: null, ts: 0, promise: null };
const STALE_MS = 60_000; // 60 seconds

function fetchStats(): Promise<StatsData | null> {
  if (cache.promise) return cache.promise;

  cache.promise = fetch('/api/v1/stats')
    .then((res) => {
      if (!res.ok) return cache.data;
      return res.json();
    })
    .then((d) => {
      if (d && typeof d === 'object') {
        const stats: StatsData = {
          verifiedAgents: d.verifiedAgents ?? 0,
          blocksVerified: d.blocksVerified ?? 0,
          genomesMinted: d.genomesMinted ?? 0,
        };
        cache.data = stats;
        cache.ts = Date.now();
        return stats;
      }
      return cache.data;
    })
    .catch(() => cache.data)
    .finally(() => {
      cache.promise = null;
    });

  return cache.promise;
}

/** Test seam: clear the module-level cache between test cases. */
export function __resetStatsCache(): void {
  cache.data = null;
  cache.ts = 0;
  cache.promise = null;
}

/**
 * `initial` is the server-rendered value (root layout → footer), so the first
 * HTML carries real numbers and hydration matches it. The client still fetches
 * live numbers on mount, as before.
 */
export function useStats(refreshInterval = STALE_MS, initial: StatsData | null = null): StatsData | null {
  // Start with `initial` only (never module cache) so hydration always matches
  // the server HTML even when another consumer already populated `cache.data`.
  const [stats, setStats] = useState<StatsData | null>(initial);

  useEffect(() => {
    let cancelled = false;

    async function refresh() {
      const now = Date.now();
      if (cache.data !== null && now - cache.ts <= STALE_MS) {
        if (!cancelled) setStats(cache.data);
        return;
      }
      const data = await fetchStats();
      // A failed refresh keeps what is on screen rather than blanking it.
      if (!cancelled && data !== null) setStats(data);
    }

    refresh();
    const iv = setInterval(refresh, refreshInterval);
    return () => {
      cancelled = true;
      clearInterval(iv);
    };
  }, [refreshInterval]);

  return stats;
}
