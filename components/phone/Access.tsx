'use client';

import { useState } from 'react';
import { Switch } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import { confirmWithPasskey, send } from './connection';

/** Full access for every run on the Mac, and whether phone edits wait for review. Turning either looser setting on asks for the passkey. */
export function Access({ full, policy = 'auto', possible = true, live, onSaid }: { full: boolean; policy?: 'auto' | 'manual'; possible?: boolean; live: boolean; onSaid: (result: ActResult) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const press = async () => {
    setBusy(true);
    setError(null);
    const refused = full ? null : await confirmWithPasskey('full-access');
    const result: ActResult = refused ? { ok: false, code: 'confirm', said: refused } : await send('act', { do: 'access', full: !full, toolCallId: 'full-access' });
    setBusy(false);
    if (result.ok) onSaid(result);
    else setError(result.said);
  };
  const review = async () => {
    setBusy(true);
    setError(null);
    const next = policy === 'manual' ? 'auto' : 'manual';
    const refused = next === 'auto' ? await confirmWithPasskey('changes-auto') : null;
    const result: ActResult = refused ? { ok: false, code: 'confirm', said: refused } : await send('act', { do: 'policy', policy: next, ...(next === 'auto' ? { toolCallId: 'changes-auto' } : {}) });
    setBusy(false);
    if (result.ok) onSaid(result);
    else setError(result.said);
  };
  return (
    <section aria-label="Permissions" className="space-y-1">
      <Switch label="Review each change" hint={policy === 'manual' ? 'Every edit waits until you keep or undo it.' : 'Safe edits are kept. Turn this on and each change waits for you.'} checked={policy === 'manual'} disabled={!live || busy} onChange={() => void review()} />
      {possible && <Switch label="Full access" hint={full ? 'Nothing asks for permission, in any session on your Mac. Agents still ask when the work needs a decision from you.' : 'Agents ask before risky steps. Turn this on and nothing asks: commands, deletions, your browser and apps, sending and buying included.'} checked={full} disabled={!live || busy} onChange={() => void press()} />}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </section>
  );
}
