'use client';

import { useState } from 'react';
import { Button } from '@/components/ui';

/**
 * One press saves a finished Code Space run as an example. Its expected result is the run's own answer, so the person checks it
 * before relying on it. The project gets the example; nothing is sent anywhere.
 */
export function CodeSpaceSaveButton({ projectRoot, item, runId, onSaved }: { projectRoot: string; item: string; runId: string; onSaved?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const save = async () => {
    setBusy(true);
    const response = await fetch('/api/evals/code-space', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ do: 'save', projectRoot, item, runId }),
    }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as { error?: string } | null;
    setMessage(response?.ok ? 'Saved as an example. Check what it should do.' : body?.error ?? 'Could not save it.');
    setBusy(false);
    if (response?.ok) onSaved?.();
  };

  return (
    <div className="space-y-2">
      <Button filled className="min-h-11" disabled={busy} title="Saves this run's request and its final answer. Check what it should do before you rely on it." onClick={() => void save()}>
        Save the last run as an example
      </Button>
      {message && <p role="status" className="text-[14px] leading-6 text-ink-200">{message}</p>}
    </div>
  );
}
