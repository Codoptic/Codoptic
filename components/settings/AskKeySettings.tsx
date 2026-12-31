'use client';

import { useCallback, useEffect, useState } from 'react';
import { Keyboard, Play } from 'lucide-react';
import { Button, Switch } from '@/components/ui';
import { shortcutFromKeys } from '@/lib/ask-key/shortcutKey';
import type { AskKeyView } from '@/lib/ask-key/runtime';

/** The Codoptic Ask box: off until turned on here. Its shortcut opens a small box over any app. */
export function AskKeySettings() {
  const [view, setView] = useState<AskKeyView | null>(null);
  const [busy, setBusy] = useState<'set' | 'try' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch('/api/ask-key', { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (response?.ok) setView((await response.json()) as AskKeyView);
  }, []);
  useEffect(() => void load(), [load]);

  const send = async (body: Record<string, unknown>) => {
    setBusy(body.do === 'try' ? 'try' : 'set');
    setError(null);
    const response = await fetch('/api/ask-key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const answer = (await response?.json().catch(() => null)) as (AskKeyView & { error?: string }) | null;
    if (response?.ok && answer) {
      setView(answer);
      setPending(null);
    } else setError(answer?.error ?? 'Codoptic did not answer. Try again.');
    setBusy(null);
  };

  if (!view) return null;
  if (!view.supported) return <p className="text-sm text-ink-300">The ask box works on a Mac only.</p>;
  const shown = pending ?? view.label;
  return (
    <div className="space-y-6">
      <Switch
        label="Ask box from anywhere"
        hint={busy === 'set' && !view.on ? 'Building the ask box. A few seconds the first time.' : 'A small box over any app, opened by a shortcut. It sends to Tic, or starts a Code Space run.'}
        checked={view.on || busy === 'set'}
        disabled={busy !== null}
        onChange={(next) => void send({ do: 'set', on: next })}
      />
      {view.on && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 flex-1 basis-56 space-y-1 text-sm">
              <span className="text-ink-100">Shortcut</span>
              <input
                readOnly
                aria-label="Shortcut"
                value={recording ? 'Press the keys…' : shown}
                onFocus={() => setRecording(true)}
                onBlur={() => setRecording(false)}
                onKeyDown={(event) => {
                  event.preventDefault();
                  if (event.key === 'Escape') return void setRecording(false);
                  const next = shortcutFromKeys(event.nativeEvent);
                  if (next) setPending(next);
                }}
                className="w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-ink-100"
              />
            </label>
            {pending && pending !== view.shortcut && (
              <Button icon={Keyboard} tone="go" filled disabled={busy !== null} onClick={() => void send({ do: 'set', shortcut: pending })}>Save shortcut</Button>
            )}
          </div>
          {view.warnings.map((warning) => <p key={warning} className="text-[13px] leading-5 text-ink-300">{warning}</p>)}
          {view.hotkey === 'taken' && <p role="alert" className="text-[13px] leading-5 text-danger">Another app already uses this shortcut. Pick another.</p>}
          <Switch
            label="Start at login"
            hint="Starts the ask box when you log in. Off, it starts when you turn it on."
            checked={view.login}
            disabled={busy !== null}
            onChange={(next) => void send({ do: 'set', login: next })}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button icon={Play} disabled={busy !== null || !view.running} onClick={() => void send({ do: 'try' })} aria-label="Try the ask box now">Try it</Button>
            <span className="text-[13px] text-ink-400">{view.running ? `Press ${view.label} in any app.` : 'Not running yet.'}</span>
          </div>
        </>
      )}
      {error && <p role="alert" className="text-[13px] leading-5 text-danger">{error}</p>}
      <ul className="list-disc space-y-1 pl-5 text-[13px] leading-5 text-ink-300">
        <li>It needs no Accessibility permission. It reads no other keys and sees no screen.</li>
        <li>Esc hides it. The shortcut shows or hides it, and your words stay in the box.</li>
        <li>It shows only Codoptic on this Mac. Any other address opens in your browser.</li>
      </ul>
    </div>
  );
}
