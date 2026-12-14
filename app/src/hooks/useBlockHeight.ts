'use client';

import { useEffect, useState } from 'react';

/**
 * Shared block height fetcher — deduplicates mempool.space API calls.
 *
 * Multiple landing-page components (LiveBlockCount, LiveStats, RotatingTagline)
 * all need the current Bitcoin block height. Instead of each component fetching
 * independently (3 duplicate calls), this hook uses a module-level cache so only
 * one network request is made per refresh interval.
 */

interface CacheEntry {
  height: number | null;
  ts: number;
  promise: Promise<number | null> | null;
}

const cache: CacheEntry = { height: null, ts: 0, promise: null };
const STALE_MS = 30_000; // 30 seconds

function fetchHeight(): Promise<number | null> {
  // If there's an in-flight request, reuse it
  if (cache.promise) return cache.promise;

  cache.promise = fetch('https://mempool.space/api/blocks/tip/height')
    .then((res) => {
      if (!res.ok) return cache.height;
      return res.json() as Promise<number>;
    })
    .then((h) => {
      if (typeof h === 'number' && h > 0) {
        cache.height = h;
        cache.ts = Date.now();
      }
      return cache.height;
    })
    .catch(() => cache.height)
    .finally(() => {
      cache.promise = null;
    });

  return cache.promise;
}

/** Test seam: clear the module-level cache between test cases. */
export function __resetBlockHeightCache(): void {
  cache.height = null;
  cache.ts = 0;
  cache.promise = null;
}

export function useBlockHeight(refreshInterval = STALE_MS): number | null {
  // Always start with null so the first client render matches server HTML even
  // when another consumer already populated the module-level cache.
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function refresh() {
      const now = Date.now();
      if (cache.height !== null && now - cache.ts <= STALE_MS) {
        if (!cancelled) setHeight(cache.height);
        return;
      }
      const h = await fetchHeight();
      if (!cancelled) setHeight(h);
    }

    refresh();
    const iv = setInterval(refresh, refreshInterval);
    return () => {
      cancelled = true;
      clearInterval(iv);
    };
  }, [refreshInterval]);

  return height;
}
