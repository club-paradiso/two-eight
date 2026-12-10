'use client';

import { useSearchParams } from 'next/navigation';
import { useCallback, useMemo } from 'react';
import { decodeLibraryQuery, encodeLibraryQuery, type LibraryQuery } from './filter';

/**
 * Library search / sort / filter state, kept in the URL query string so that coming back
 * from the studio or refreshing restores it. Writes go through `history.replaceState`
 * (integrated with the Next router, see the "Native History API" guide): no navigation,
 * no extra history entries, and `useSearchParams` re-renders with the new values.
 *
 * Must be rendered inside a `<Suspense>` boundary (useSearchParams on a prerendered route).
 */
export function useLibraryQuery(): { query: LibraryQuery; update: (patch: Partial<LibraryQuery>) => void; replace: (next: LibraryQuery) => void } {
  const searchParams = useSearchParams();
  const query = useMemo(() => decodeLibraryQuery(searchParams), [searchParams]);

  const replace = useCallback((next: LibraryQuery) => {
    const qs = encodeLibraryQuery(next);
    const url = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    // `null` state on purpose: Next copies its own history state in and then updates useSearchParams.
    window.history.replaceState(null, '', url);
  }, []);

  const update = useCallback(
    (patch: Partial<LibraryQuery>) => {
      // Merge with the URL as it is right now; the hook's value can lag one transition behind.
      const current = decodeLibraryQuery(new URLSearchParams(window.location.search));
      replace({ ...current, ...patch });
    },
    [replace],
  );

  return { query, update, replace };
}
