'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import type { AlertEvent, AlertSettings, AlertSettingsView } from '@/lib/alerts/settings';
import { Button, Field, field } from '@/components/runs/ui';
import { PERMISSION_EVENT } from './AlertListener';

type View = AlertSettingsView & { problem: string | null };
type Channel = 'mac' | 'email' | 'ntfy';
type Result = { ok: boolean; text: string };

const EVENTS: Array<{ id: AlertEvent; label: string }> = [
  { id: 'needsYou', label: 'It needs an answer or approval' },
  { id: 'finished', label: 'It finished or failed' },
  { id: 'stuck', label: 'The model has not answered for 5 minutes' },
  { id: 'scheduleFailing', label: 'A scheduled run has failed 3 times in a row' },
];

async function call(url: string, init?: RequestInit): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  try {
    const response = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } });
    const body = (await response.json().catch(() => null)) as { error?: string | { message?: string } } | null;
    if (response.ok) return { ok: true, value: body };
    return { ok: false, error: (typeof body?.error === 'string' ? body.error : body?.error?.message) ?? 'Codoptic did not answer. Try again.' };
  } catch {
    return { ok: false, error: 'Codoptic could not be reached. Check that it is running.' };
  }
}

function Check({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (next: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex gap-3">
      <input id={id} type="checkbox" checked={checked} aria-describedby={hint ? `${id}-hint` : undefined} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--rl-accent)]" />
      <div>
        <label htmlFor={id} className="text-[13px]">{label}</label>
        {hint && <p id={`${id}-hint`} className="text-[13px] text-[var(--rl-muted)]">{hint}</p>}
      </div>
    </div>
  );
}

function Say({ result }: { result: Result | null }) {
  return (
    <p role="status" className="min-h-5 text-[13px]" style={{ color: result && !result.ok ? 'var(--rl-edit)' : 'var(--rl-muted)' }}>
      {result?.text}
    </p>
  );
}

const newTopic = () => `codoptic-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;

/** Settings: how a run reaches the person, one section for each way. Nothing is sent until the choices are saved. */
export function AlertSettingsPage() {
  const [view, setView] = useState<View | null>(null);
  const [draft, setDraft] = useState<AlertSettings | null>(null);
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [ownServer, setOwnServer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [tests, setTests] = useState<Partial<Record<Channel, Result>>>({});

  useEffect(() => {
    let left = false;
    void call('/api/alerts/settings').then((read) => {
      if (left) return;
      if (read.ok) {
        const next = read.value as View;
        setView(next);
        setDraft(next.settings);
        setOwnServer(next.settings.email.server.host !== '');
      } else setResult({ ok: false, text: read.error });
    });
    return () => {
      left = true;
    };
  }, []);

  if (!view || !draft) {
    return <div className="p-6 text-[13px] text-[var(--rl-text)]">{result ? <Say result={result} /> : 'Loading…'}</div>;
  }

  const changed = password !== '' || token !== '' || JSON.stringify(draft) !== JSON.stringify(view.settings);
  const edit = <K extends Channel>(channel: K, change: Partial<AlertSettings[K]>) => setDraft({ ...draft, [channel]: { ...draft[channel], ...change } });
  const editServer = (change: Partial<AlertSettings['email']['server']>) => edit('email', { server: { ...draft.email.server, ...change } });

  const save = async () => {
    setBusy(true);
    const saved = await call('/api/alerts/settings', { method: 'PUT', body: JSON.stringify({ settings: draft, smtpPassword: password || undefined, ntfyToken: token || undefined }) });
    setBusy(false);
    if (!saved.ok) return setResult({ ok: false, text: saved.error });
    const next = saved.value as View;
    setView(next);
    setDraft(next.settings);
    setPassword('');
    setToken('');
    setResult({ ok: true, text: 'Saved.' });
  };

  const test = async (channel: Channel) => {
    setBusy(true);
    if (channel === 'mac' && 'Notification' in window && Notification.permission === 'default') {
      await Notification.requestPermission();
      window.dispatchEvent(new Event(PERMISSION_EVENT));
      // The page reconnects as one that may notify before the test is sent.
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    const sent = await call('/api/alerts/test', { method: 'POST', body: JSON.stringify({ channel }) });
    setBusy(false);
    setTests((all) => ({ ...all, [channel]: sent.ok ? { ok: true, text: (sent.value as { message: string }).message } : { ok: false, text: sent.error } }));
  };

  // Called as plain functions, not as components, so typing in a field does not remount it.
  const events = (channel: Channel) => (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-[13px] text-[var(--rl-muted)]">Tell me when</legend>
      {EVENTS.map(({ id, label }) => (
        <Check key={id} label={label} checked={draft[channel].events[id]} onChange={(on) => edit(channel, { events: { ...draft[channel].events, [id]: on } })} />
      ))}
    </fieldset>
  );
  const section = (channel: Channel, title: string, about: string, children: ReactNode) => (
    <section aria-label={title} className="space-y-4 border-t border-[var(--rl-rule)] pt-6">
      <div>
        <h2 className="text-[15px] font-semibold">{title}</h2>
        <p className="text-[13px] text-[var(--rl-muted)]">{about}</p>
      </div>
      <Check label={`Send alerts ${channel === 'mac' ? 'on this Mac' : channel === 'email' ? 'by email' : 'through ntfy'}`} checked={draft[channel].enabled} onChange={(enabled) => edit(channel, { enabled })} />
      {draft[channel].enabled && (
        <div className="space-y-4 pl-7">
          {children}
          {events(channel)}
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={busy || changed} onClick={() => void test(channel)}>Send a test</Button>
            {changed && <span className="text-[13px] text-[var(--rl-muted)]">Save first, then test.</span>}
            <Say result={tests[channel] ?? null} />
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div className="h-full overflow-y-auto bg-[var(--rl-ground)] text-[var(--rl-text)]">
      <form
        className="mx-auto w-full max-w-2xl space-y-8 px-4 py-6"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <header>
          <h1 className="text-[22px] font-semibold">Settings</h1>
          <p className="text-[13px] text-[var(--rl-muted)]">How your runs reach you when you are not looking at them.</p>
        </header>

        {view.problem && <p role="alert" className="rounded-md border border-[var(--rl-edit)] px-3 py-2 text-[13px]">{view.problem}</p>}

        {section('mac', 'This Mac', 'A notification, and a mark on the Codoptic tab. Shows the project and task name.', null)}

        {section(
          'email',
          'Email',
          'Shows the project, the task and exactly what a request would do. Anything that looks like a secret is removed.',
          <>
            <Field label="Send alerts to">
              <input type="email" required autoComplete="email" className={field} value={draft.email.to} onChange={(event) => edit('email', { to: event.target.value })} />
            </Field>
            <Check
              label="Let me answer by replying"
              hint="Each alert has links that open a reply with the answer already written, or write your own words: an answer, an instruction, or what to do next after a run finishes. A reply can approve anything a run asks for, including risky commands, so anyone who can use your mailbox could too. Each reply works once, for one request, within 24 hours."
              checked={draft.email.replies}
              onChange={(replies) => edit('email', { replies })}
            />
            <Check
              label="Send from a different mailbox"
              hint={view.serverMailbox ? `Off: alerts are sent from ${view.serverMailbox.user}, set in .env.local.` : 'No mailbox is set in .env.local, so enter one here.'}
              checked={ownServer}
              onChange={(on) => {
                setOwnServer(on);
                if (!on) editServer({ host: '', user: '', imapHost: '' });
              }}
            />
            {ownServer && (
              <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
                <Field label="Outgoing server (SMTP)"><input required className={field} value={draft.email.server.host} onChange={(event) => editServer({ host: event.target.value })} /></Field>
                <Field label="Port"><input required type="number" min={1} max={65535} className={field} value={draft.email.server.port} onChange={(event) => editServer({ port: Number(event.target.value) })} /></Field>
                <Field label="Incoming server (IMAP), for replies"><input className={field} placeholder="Worked out from the outgoing server" value={draft.email.server.imapHost} onChange={(event) => editServer({ imapHost: event.target.value })} /></Field>
                <Field label="Port"><input required type="number" min={1} max={65535} className={field} value={draft.email.server.imapPort} onChange={(event) => editServer({ imapPort: Number(event.target.value) })} /></Field>
                <Field label="User name"><input required autoComplete="off" className={field} value={draft.email.server.user} onChange={(event) => editServer({ user: event.target.value })} /></Field>
                <span className="hidden sm:block" />
                <Field label={view.has.smtpPassword ? 'Password (saved; type to replace it)' : 'Password'}>
                  <input type="password" autoComplete="new-password" className={field} value={password} onChange={(event) => setPassword(event.target.value)} />
                </Field>
              </div>
            )}
          </>,
        )}

        {section(
          'ntfy',
          'Phone, through ntfy',
          'Install the ntfy app and subscribe to your topic. Messages show the project, the task and exactly what a request would do, with secrets removed, and pass through the ntfy server.',
          <>
            <Field label="Topic">
              <input required className={field} value={draft.ntfy.topic} onChange={(event) => edit('ntfy', { topic: event.target.value })} />
            </Field>
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => edit('ntfy', { topic: newTopic() })}>Make a private topic</Button>
              <span className="text-[13px] text-[var(--rl-muted)]">Anyone who knows the topic can read it, and answer for you.</span>
            </div>
            <Check
              label="Let me answer from the phone"
              hint="Buttons approve, decline, stop or pick an answer, including for risky commands. Tap a message to write your own words. Each answer works once, within 24 hours."
              checked={draft.ntfy.replies}
              onChange={(replies) => edit('ntfy', { replies })}
            />
            <Field label="Server">
              <input required type="url" className={field} value={draft.ntfy.server} onChange={(event) => edit('ntfy', { server: event.target.value })} />
            </Field>
            <Field label={view.has.ntfyToken ? 'Access token (saved; type to replace it)' : 'Access token, if your server needs one'}>
              <input type="password" autoComplete="off" className={field} value={token} onChange={(event) => setToken(event.target.value)} />
            </Field>
          </>,
        )}

        <section aria-label="Timing" className="space-y-4 border-t border-[var(--rl-rule)] pt-6">
          <h2 className="text-[15px] font-semibold">Timing</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Wait before email and ntfy (seconds)">
              <input type="number" min={0} max={3600} required className={field} value={draft.delaySeconds} onChange={(event) => setDraft({ ...draft, delaySeconds: Number(event.target.value) })} />
            </Field>
            <Field label="Skip finished runs shorter than (minutes)">
              <input type="number" min={0} max={1440} step="any" required className={field} value={draft.minRunMinutes} onChange={(event) => setDraft({ ...draft, minRunMinutes: Number(event.target.value) })} />
            </Field>
          </div>
        </section>

        <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-[var(--rl-rule)] bg-[var(--rl-ground)] py-4">
          <Button type="submit" primary disabled={busy || !changed}>Save</Button>
          <Say result={result} />
        </div>
      </form>
    </div>
  );
}
