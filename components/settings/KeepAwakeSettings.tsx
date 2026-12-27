'use client';

import { useEffect, useState } from 'react';
import { Segmented } from '@/components/ui/Segmented';
import { ErrorLine } from '@/components/ui/ErrorLine';
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';
import type { AwakeMode } from '@/lib/power/keepAwake';

const OPTIONS: ReadonlyArray<{ id: AwakeMode; label: string }> = [
  { id: 'always', label: 'Always' },
  { id: 'mains', label: 'Only on mains power' },
  { id: 'off', label: 'Off' },
];

const URL = '/api/settings/keep-awake';

/** Keeps the Mac from sleeping while a run works, so a mission goes on overnight. Saved on the Mac; the screen still turns off. */
export function KeepAwakeSettings() {
  const [mode, setMode] = useState<AwakeMode | null>(null);
  const [holding, setHolding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchWithTimeout(URL, { method: 'GET' })
      .then(async (response) => {
        if (!response.ok) throw new Error('load');
        const body = (await response.json()) as { mode: AwakeMode; holding: boolean };
        if (alive) {
          setMode(body.mode);
          setHolding(body.holding);
        }
      })
      .catch(() => {
        if (alive) setError('Could not read this setting. Check that Codoptic is running.');
      });
    return () => {
      alive = false;
    };
  }, []);

  const choose = async (next: AwakeMode) => {
    if (saving || next === mode) return;
    const before = mode;
    setSaving(true);
    setError(null);
    setMode(next);
    try {
      const response = await fetchWithTimeout(URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: next }) });
      if (!response.ok) throw new Error('save');
      const body = (await response.json()) as { mode: AwakeMode; holding: boolean };
      setMode(body.mode);
      setHolding(body.holding);
    } catch {
      setMode(before);
      setError('Could not save this setting. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      {mode ? (
        <Segmented label="Keep this Mac awake" value={mode} options={OPTIONS} onChange={(next) => void choose(next)} />
      ) : (
        !error && <p className="text-[13px] leading-5 text-ink-400">Reading the setting.</p>
      )}
      <p className="text-[13px] leading-5 text-ink-400">
        The screen still turns off, and closing the lid still puts the Mac to sleep.
      </p>
      {mode && (
        <p className="text-[13px] leading-5 text-ink-300" role="status">
          {holding ? 'Holding this Mac awake now.' : 'Not holding this Mac awake now.'}
        </p>
      )}
      <ErrorLine message={error} />
    </div>
  );
}
