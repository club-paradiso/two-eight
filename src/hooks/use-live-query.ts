'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { subscribeToChanges, type StoreName } from '@/engines/storage/db';

export interface LiveQuery<T> {
  data: T | undefined;
  /** True until the first result (or error) arrives. Re-runs keep the previous data visible. */
  loading: boolean;
  error: unknown;
  reload: () => void;
}

/**
 * Runs an IndexedDB read and re-runs it whenever one of `stores` changes, in this tab
 * or another one (the storage layer broadcasts every write).
 *
 * `deps` works like an effect dependency list for the query closure.
 */
export function useLiveQuery<T>(query: () => Promise<T>, deps: readonly unknown[], stores?: readonly StoreName[]): LiveQuery<T> {
  const [state, setState] = useState<{ data: T | undefined; loading: boolean; error: unknown }>({
    data: undefined,
    loading: true,
    error: null,
  });
  const queryRef = useRef(query);
  useLayoutEffect(() => {
    queryRef.current = query;
  });
  const runId = useRef(0);
  const storesKey = stores ? stores.join(',') : '*';

  const run = useCallback(() => {
    const id = ++runId.current;
    queryRef.current().then(
      (data) => {
        if (id === runId.current) setState({ data, loading: false, error: null });
      },
      (error: unknown) => {
        if (id === runId.current) setState((prev) => ({ data: prev.data, loading: false, error }));
      },
    );
  }, []);

  useEffect(() => {
    const counter = runId;
    run();
    const watched = storesKey === '*' ? null : new Set(storesKey.split(','));
    const off = subscribeToChanges((changed) => {
      if (!watched || changed.some((store) => watched.has(store))) run();
    });
    return () => {
      counter.current++;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, storesKey, ...deps]);

  return { ...state, reload: run };
}
