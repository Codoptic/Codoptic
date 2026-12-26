'use client';

import { NoAnswer } from './NoAnswer';
import { useCallback, useEffect, useState } from 'react';
import { Check, ShieldCheck } from 'lucide-react';
import { Button, Switch } from '@/components/ui';
import { MacSetupDialog } from './MacSetupDialog';
import type { MacControlView } from '@/lib/mac-control/helper';

const PERMISSIONS = [
  { what: 'accessibility', name: 'Accessibility', why: 'To read windows as text, press buttons and type.', needed: true },
  { what: 'screen', name: 'Screen & System Audio Recording', why: 'Only for pictures of windows. Reading them as text works without it.', needed: false },
] as const;

export function MacControlSettings() {
  const [view, setView] = useState<MacControlView | null>(null);
  const [busy, setBusy] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingUp, setSettingUp] = useState<'all' | 'accessibility' | 'screen' | null>(null);
  const load = useCallback(async () => {
    const response = await fetch('/api/mac-control', { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (response?.ok) setView((await response.json()) as MacControlView);
    setUnreachable(!response?.ok);
  }, []);
  useEffect(() => void load(), [load]);
  // The person answers in System Settings, so the page looks again while the required permission is missing. The optional screen permission is not waited for.
  const waiting = Boolean(view?.running && !view.accessibility);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 2_000);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    const response = await fetch('/api/mac-control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const answer = (await response?.json().catch(() => null)) as (MacControlView & { error?: string }) | null;
    if (response?.ok && answer) setView(answer);
    else setError(answer?.error ?? 'Codoptic did not answer. Try again.');
    setBusy(false);
  };

  if (!view && unreachable) return <NoAnswer onRetry={() => void load()} />;
  if (!view) return <p className="text-sm text-ink-400">Checking…</p>;
  if (!view.supported) return <p className="text-sm text-ink-300">This works on a Mac only.</p>;
  return (
    <div className="space-y-6">
      <Switch
        label="Let the agent use apps on this Mac"
        hint={busy && !view.on ? 'Adding the Codoptic app. A few seconds the first time.' : 'Asks once per app: to look, or to use. Full access skips this.'}
        checked={view.on || (busy && !view.on)}
        disabled={busy}
        onChange={(next) => (next ? setSettingUp('all') : void send({ do: 'off' }))}
      />
      {settingUp && <MacSetupDialog need={settingUp === 'all' ? undefined : settingUp} onDone={() => { setSettingUp(null); void load(); }} onClose={() => { setSettingUp(null); void load(); }} />}
      {error && <p role="alert" className="text-[13px] leading-5 text-danger">{error}</p>}
      {view.on && (
        <>
          {!view.running && <p className="text-[13px] leading-5 text-ink-300">Starts when needed. <button type="button" className="ui-target text-accent underline underline-offset-2" onClick={() => void send({ do: 'on' })}>Start now</button> to see its permissions.</p>}
          {view.running && (
            <ul className="divide-y divide-ink-700 border-y border-ink-700">
              {PERMISSIONS.map((item) => (
                <li key={item.what} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="text-sm font-medium text-ink-100">{item.name}</p>
                    <p className="text-[13px] leading-5 text-ink-400">{item.why}</p>
                  </div>
                  {view[item.what] ? (
                    <span className="flex items-center gap-1.5 text-[13px] text-accent-cool"><Check size={16} aria-hidden />Allowed</span>
                  ) : (
                    <Button icon={ShieldCheck} tone="go" filled={item.needed} disabled={busy} aria-label={`Set up ${item.name}`} onClick={() => setSettingUp(item.what)}>Set up</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <ul className="list-disc space-y-1 pl-5 text-[13px] leading-5 text-ink-300">
        <li>Press <strong>Esc twice</strong>, or use the arrow icon in the menu bar, to stop it at once. It then has to ask again.</li>
        <li>It waits while you are using the mouse or keyboard. For shortcuts, clicks and some menus the app it uses comes to the front for a moment.</li>
        <li>It can never use password managers, banking and wallet apps, terminals, code editors or System Settings. For browsers, see Browsers.</li>
        <li>What it sees in an app goes to your model provider.</li>
      </ul>
    </div>
  );
}
