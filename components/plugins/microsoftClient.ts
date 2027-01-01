'use client';

import { useCallback, useEffect, useState } from 'react';
import type { MicrosoftAppId } from '@/lib/microsoft/scopes';
import { call } from './googleClient';

/** The Mac route that sets up and uses Microsoft 365. The app id and tenant travel in the body only. */
export const MICROSOFT_ROUTE = '/api/tic/microsoft';

/** What the Mac route answers for Microsoft 365 (app/api/tic/microsoft/route.ts). */
export interface MicrosoftStatus {
  configured: boolean;
  connected: boolean;
  ended?: boolean;
  account?: string;
  tenant?: string;
  lastFailure?: string;
  grantedScopes?: string[];
  apps?: Record<MicrosoftAppId, boolean>;
  needsSignIn?: MicrosoftAppId[];
  use?: { tic: boolean; code: boolean };
}

/** The status, loaded once and again on demand. `problem` says why it could not load. */
export function useMicrosoftStatus() {
  const [status, setStatus] = useState<MicrosoftStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    const reply = await call<MicrosoftStatus>(MICROSOFT_ROUTE);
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
