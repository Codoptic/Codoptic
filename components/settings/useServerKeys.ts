'use client';

import { useEffect, useState } from 'react';

let known: ReadonlySet<string> | null = null;

/** The providers whose key the server holds, by id. Never a key. Null until the server has answered. */
export function useServerKeys(): ReadonlySet<string> | null {
  const [keys, setKeys] = useState(known);
  useEffect(() => {
    let left = false;
    void fetch('/api/agent/keys')
      .then((response) => (response.ok ? (response.json() as Promise<{ providers: string[] }>) : null))
      .then((body) => {
        if (!body) return;
        known = new Set(body.providers);
        if (!left) setKeys(known);
      })
      .catch(() => undefined);
    return () => {
      left = true;
    };
  }, []);
  return keys;
}
