'use client';

import { useState } from 'react';
import { Switch } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import { confirmWithPasskey, send } from './connection';

/** One switch for every run on the Mac. Turning it on asks for the passkey; turning it off never does. */
export function Access({ full, live, onSaid }: { full: boolean; live: boolean; onSaid: (result: ActResult) => void }) {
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
  return (
    <section aria-label="Permissions" className="space-y-1">
      <Switch label="Full access" hint={full ? 'Nothing asks for permission, in any session on your Mac. Agents still ask when the work needs a decision from you.' : 'Agents ask before risky steps. Turn this on and nothing asks: commands, deletions, your browser and apps, sending and buying included.'} checked={full} disabled={!live || busy} onChange={() => void press()} />
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </section>
  );
}
