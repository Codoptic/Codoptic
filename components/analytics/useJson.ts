'use client';

import { useEffect, useState } from 'react';

/**
 * Reads one JSON route. The data is only returned for the address it was read from, so a changed filter never shows the old figures
 * under the new name. `retry` asks again for the same address.
 */
export function useJson<T>(url: string | null, label: string): { data: T | null; error: string | null; loading: boolean; retry: () => void } {
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string | null }>({ url: null, data: null, error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal, cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`${label} could not be loaded (${res.status}).`);
        return (await res.json()) as T;
      })
      .then((data) => setState({ url, data, error: null }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ url, data: null, error: err instanceof Error ? err.message : `${label} could not be loaded.` });
      });
    return () => controller.abort();
  }, [url, attempt, label]);

  const current = url !== null && state.url === url;
  return { data: current ? state.data : null, error: current ? state.error : null, loading: url !== null && !current, retry: () => setAttempt((n) => n + 1) };
}
