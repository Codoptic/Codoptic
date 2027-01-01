'use client';

import { useEffect, useState } from 'react';
import { Switch } from '@/components/ui';
import { ErrorLine } from '@/components/ui/ErrorLine';
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';
import type { AlwaysOnView } from '@/lib/power/alwaysOn';

const URL = '/api/settings/always-on';

/** What the switch does, then what it cannot do. Kept here so the words are tested. */
export const ALWAYS_ON_HINT = 'Codoptic starts when you log in, and this Mac stays awake while a Tic job runs or is due within 10 minutes. It can\u2019t wake a Mac that is already asleep or has its lid closed.';

/** Tic always on: Codoptic starts at login and keeps this Mac awake for Tic jobs. Off until the person turns it on. */
export function AlwaysOnSettings() {
  const [view, setView] = useState<AlwaysOnView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetchWithTimeout(URL, { method: 'GET' })
      .then(async (response) => {
        if (!response.ok) throw new Error('load');
        const body = (await response.json()) as AlwaysOnView;
        if (alive) setView(body);
      })
      .catch(() => {
        if (alive) setError('Could not read this setting. Check that Codoptic is running.');
      });
    return () => {
      alive = false;
    };
  }, []);

  const change = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithTimeout(URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) });
      const body = (await response.json().catch(() => null)) as (AlwaysOnView & { error?: string }) | null;
      if (!response.ok || !body) throw new Error(body?.error ?? 'save');
      setView(body);
    } catch (caught) {
      setError(caught instanceof Error && caught.message !== 'save' ? caught.message : 'Could not save this setting. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (!view) return error ? <ErrorLine message={error} /> : <p className="text-[13px] leading-5 text-ink-400">Reading the setting.</p>;
  if (!view.supported) return <p className="text-[13px] leading-5 text-ink-400">Tic always on works on a Mac only.</p>;
  return (
    <div className="space-y-3">
      <Switch
        label="Tic always on"
        hint={ALWAYS_ON_HINT}
        checked={view.on}
        disabled={busy}
        onChange={(next) => void change(next)}
      />
      {view.on && (
        <p className="text-[13px] leading-5 text-ink-300" role="status">
          {view.holding ? 'Holding this Mac awake for a Tic job now.' : 'Not holding this Mac awake now.'}
        </p>
      )}
      {view.warnings.map((warning) => (
        <p key={warning} className="text-[13px] leading-5 text-ink-300">{warning}</p>
      ))}
      <ErrorLine message={error} />
    </div>
  );
}
