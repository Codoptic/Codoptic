'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectedApp, PluginAction, PluginAnswer, PluginsView } from '@/lib/plugins/types';
import { loadPlugins, PluginsLoadError, sendPlugins } from './api';

/** How often the page asks again while an app is signing in. */
export const SIGN_IN_POLL_MS = 2000;

/** The page asks again only while something is still signing in: nothing to wait for, nothing to ask. */
export function needsPolling(connected: readonly ConnectedApp[]): boolean {
  return connected.some((app) => app.state === 'connecting');
}

/**
 * The Plugins page's state: the view, the load error, the keys of changes on their way, and the last plain line.
 * A second press on the same key while the first is on its way is ignored, so a double press sends one change.
 */
export function usePlugins(send: typeof fetch = fetch) {
  const [view, setView] = useState<PluginsView | null>(null);
  const [loadError, setLoadError] = useState<'offline' | 'failed' | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [says, setSays] = useState<string | null>(null);
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await loadPlugins(send);
      if (mounted.current) {
        setView(next);
        setLoadError(null);
      }
    } catch (error) {
      if (mounted.current) setLoadError(error instanceof PluginsLoadError ? error.kind : 'failed');
    }
  }, [send]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  const polling = view ? needsPolling(view.connected) : false;
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => void load(), SIGN_IN_POLL_MS);
    return () => clearInterval(timer);
  }, [polling, load]);

  /** Sends one change. Returns null when the same key is already on its way. */
  const run = useCallback(
    async (key: string, action: PluginAction): Promise<PluginAnswer | null> => {
      if (inFlight.current.has(key)) return null;
      inFlight.current.add(key);
      setPending(new Set(inFlight.current));
      setSays(null);
      const answer = await sendPlugins(action, send);
      inFlight.current.delete(key);
      if (mounted.current) {
        setPending(new Set(inFlight.current));
        if (answer.ok) setView(answer.view);
        else setSays(answer.says);
      }
      return answer;
    },
    [send],
  );

  return { view, loadError, pending, says, setSays, load, run };
}
