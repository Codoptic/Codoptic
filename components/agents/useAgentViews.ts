'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AgentView } from '@/lib/agents/outside/overview';

export interface AgentViews {
  /** Null until the first answer. The programs can take several seconds to be asked, so nothing waits on this. */
  views: AgentView[] | null;
  /** The check is running now, from the start or from "I signed in". */
  checking: boolean;
  /** Codoptic could not be asked. */
  failed: boolean;
  /** Asks the programs again, after the person has signed in or installed one. */
  recheck: () => Promise<void>;
}

/** The other agents on this Mac, read once when `enabled` first turns on, and again when asked. Asking starts each program, so it waits until someone needs the answer. */
export function useAgentViews(enabled = true): AgentViews {
  const [views, setViews] = useState<AgentView[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);

  const ask = useCallback(async (again: boolean) => {
    setChecking(true);
    try {
      const response = await fetch(`/api/agents${again ? '?again=1' : ''}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { agents: AgentView[] };
      setViews(body.agents);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) void ask(false);
  }, [enabled, ask]);

  const recheck = useCallback(() => ask(true), [ask]);
  return { views, checking, failed, recheck };
}
