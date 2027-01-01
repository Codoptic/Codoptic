'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AppId } from '@/lib/google/scopes';

/** The Mac route that sets up and uses Google. Secrets travel in the body only. */
export const GOOGLE_ROUTE = '/api/tic/google';

export type Reply<T> = { ok: true; data: T } | { ok: false; error: string };

/** One request to a Mac route. A refused or unreachable Mac says so in words, and nothing is changed. */
export async function call<T>(path: string, body?: Record<string, unknown>): Promise<Reply<T>> {
  let response: Response;
  try {
    response = await fetch(path, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' }
      : { cache: 'no-store' });
  } catch {
    return { ok: false, error: "Can't reach this Mac just now. Nothing was changed." };
  }
  const data = (await response.json().catch(() => null)) as (Partial<T> & { error?: string }) | null;
  if (!response.ok || !data) return { ok: false, error: data?.error ?? 'This Mac did not answer. Nothing was changed.' };
  return { ok: true, data: data as T };
}

/** What the Mac route answers for Google. */
export interface GoogleStatus {
  configured: boolean;
  connected: boolean;
  ended?: boolean;
  email?: string;
  mayEnd?: boolean;
  /** The words of the last sign-in that failed, until the next start or a success. */
  lastFailure?: string;
  grantedScopes?: string[];
  apps?: Record<AppId, boolean>;
  needsSignIn?: AppId[];
  use?: { tic: boolean; code: boolean };
}

/** The status, loaded once and again on demand. `problem` says why it could not load. */
export function useGoogleStatus() {
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    const reply = await call<GoogleStatus>(GOOGLE_ROUTE);
    if (reply.ok) {
      setStatus(reply.data);
      setProblem(null);
    } else setProblem(reply.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return { status, problem, setProblem, load };
}
