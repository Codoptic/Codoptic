'use client';

import { useEffect, useState } from 'react';
import { Switch } from '@/components/ui';
import { ErrorLine } from '@/components/ui/ErrorLine';
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';

const URL = '/api/settings/terminal-approval';

/** The one line under the switch. Kept here so the words are tested. */
export const TERMINAL_APPROVAL_HINT = 'Any program running as you could then approve steps too, when the sandbox is off.';

/** "Approve from the terminal and editors": off until the person turns it on once (V4 point 1). */
export function TerminalApprovalSettings() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetchWithTimeout(URL, { method: 'GET' })
      .then(async (response) => {
        if (!response.ok) throw new Error('load');
        const body = (await response.json()) as { on: boolean };
        if (alive) setOn(body.on);
      })
      .catch(() => {
        if (alive) setError('Could not read this setting. Check that Codoptic is running.');
      });
    return () => {
      alive = false;
    };
  }, []);

  const change = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithTimeout(URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: next }) });
      const body = (await response.json().catch(() => null)) as { on?: boolean; error?: string } | null;
      if (!response.ok || !body || typeof body.on !== 'boolean') throw new Error(body?.error ?? 'save');
      setOn(body.on);
    } catch (caught) {
      setError(caught instanceof Error && caught.message !== 'save' ? caught.message : 'Could not save this setting. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (on === null) return error ? <ErrorLine message={error} /> : <p className="text-[13px] leading-5 text-ink-400">Reading the setting.</p>;
  return (
    <div className="space-y-3">
      <Switch label="Approve from the terminal and editors" hint={TERMINAL_APPROVAL_HINT} checked={on} disabled={busy} onChange={(next) => void change(next)} />
      <ErrorLine message={error} />
    </div>
  );
}
