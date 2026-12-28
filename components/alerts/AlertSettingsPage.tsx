'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import type { SentEntry } from '@/lib/alerts/sentLog';
import type { AlertEvent, AlertSettings, AlertSettingsView } from '@/lib/alerts/settings';
import { Check, CircleAlert, RefreshCw, Send, Shuffle } from 'lucide-react';
import { Button, Field, IconButton, Switch, field } from '@/components/ui';
import { ALERT_LINK_EVENT, PERMISSION_EVENT } from './AlertListener';

type View = AlertSettingsView & { problem: string | null; sent?: SentEntry[] };
type Channel = 'mac' | 'email' | 'ntfy';
type Result = { ok: boolean; text: string };

const EVENTS: Array<{ id: AlertEvent; label: string }> = [
  { id: 'needsYou', label: 'It needs an answer or approval' },
  { id: 'finished', label: 'It finished or failed' },
  { id: 'stuck', label: 'The model has not answered for 5 minutes' },
  { id: 'scheduleFailing', label: 'A scheduled run has failed 3 times in a row' },
  { id: 'stillGoing', label: 'A run is still going after 30 minutes' },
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

function Say({ result }: { result: Result | null }) {
  return (
    <p role="status" className={`min-h-5 text-[13px] ${result && !result.ok ? 'text-danger' : 'text-ink-400'}`}>
      {result?.text}
    </p>
  );
}

const newTopic = () => `codoptic-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;

/** Changes not saved yet, kept while the person looks at another section. In this page's memory only. */
let unsaved: { draft: AlertSettings; password: string; token: string; ownServer: boolean } | null = null;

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
  const [reads, setReads] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const onLink = (event: Event) => setPaused((event as CustomEvent<{ paused: boolean }>).detail.paused);
    window.addEventListener(ALERT_LINK_EVENT, onLink);
    return () => window.removeEventListener(ALERT_LINK_EVENT, onLink);
  }, []);

  useEffect(() => {
    let left = false;
    // A server that never answers must not leave the page on "Loading…" forever.
    void call('/api/alerts/settings', { signal: AbortSignal.timeout(10_000) }).then((read) => {
      if (left) return;
      if (read.ok) {
        const next = read.value as View;
        setView(next);
        setDraft(unsaved?.draft ?? next.settings);
        setOwnServer(unsaved?.ownServer ?? next.settings.email.server.host !== '');
        if (unsaved) {
          setPassword(unsaved.password);
          setToken(unsaved.token);
          setResult({ ok: true, text: 'Your changes from before are still here, not saved yet.' });
        }
      } else setResult({ ok: false, text: read.error });
    });
    return () => {
      left = true;
    };
  }, [reads]);

  const changed = Boolean(view && draft) && (password !== '' || token !== '' || JSON.stringify(draft) !== JSON.stringify(view!.settings));
  useEffect(() => {
    if (view && draft) unsaved = changed ? { draft, password, token, ownServer } : null;
  }, [view, draft, password, token, ownServer, changed]);

  if (!view || !draft) {
    if (result && !result.ok)
      return (
        <div role="alert" className="space-y-3 p-6 text-[13px] text-ink-100">
          <p className="text-danger">{result.text}</p>
          <IconButton icon={RefreshCw} tone="warn" label="Try again" tip="Load alert settings again" onClick={() => { setResult(null); setReads((n) => n + 1); }} />
        </div>
      );
    return <div className="p-6 text-[13px] text-ink-100">{result ? <Say result={result} /> : 'Loading…'}</div>;
  }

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
      <legend className="mb-2 text-[13px] text-ink-400">Tell me when</legend>
      {EVENTS.map(({ id, label }) => (
        <Switch key={id} label={label} checked={draft[channel].events[id]} onChange={(on) => edit(channel, { events: { ...draft[channel].events, [id]: on } })} />
      ))}
    </fieldset>
  );
  const section = (channel: Channel, title: string, about: string, children: ReactNode) => (
    <section aria-label={title} className="space-y-5 border-t border-ink-700 pt-5 first:border-0 first:pt-0">
      <Switch label={title} hint={about} checked={draft[channel].enabled} onChange={(enabled) => edit(channel, { enabled })} />
      {draft[channel].enabled && (
        <div className="space-y-5">
          {children}
          {events(channel)}
          <div className="flex flex-wrap items-center gap-3">
            <IconButton icon={Send} disabled={busy || changed} onClick={() => void test(channel)} label="Send a test" tip={changed ? undefined : 'Send a test'} />
            {changed && <span className="text-[13px] text-ink-400">Save first, then test.</span>}
            <Say result={tests[channel] ?? null} />
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div className="text-ink-100">
      {paused && <p role="alert" className="mb-8 rounded-md border border-warn px-3 py-2 text-[13px]">Alerts are paused. Codoptic cannot reach its server. It keeps trying.</p>}
      <form
        className="space-y-8"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >

        {view.problem && <p role="alert" className="rounded-md border border-warn px-3 py-2 text-[13px]">{view.problem}</p>}

        {section(
          'mac',
          'This Mac',
          'A notification, and a mark on the Codoptic tab. Shows the project and task name.',
          typeof Notification !== 'undefined' && Notification.permission === 'denied' ? (
            <p className="text-[13px] leading-5 text-warn">Notifications are blocked for this site in the browser. Allow them in the site settings; until then only the tab mark shows.</p>
          ) : null,
        )}

        {section(
          'email',
          'Email',
          'Shows the project, the task and exactly what a request would do. Anything that looks like a secret is removed.',
          <>
            <Field label="Send alerts to">
              <input type="text" inputMode="email" autoCapitalize="off" spellCheck={false} required autoComplete="email" placeholder="you@example.com, second@example.com" className={field} value={draft.email.to} onChange={(event) => edit('email', { to: event.target.value })} />
            </Field>
            <p className="!mt-1.5 text-[13px] leading-5 text-ink-400">Separate several addresses with commas. Each gets every alert, and any of them can answer.</p>
            <Switch
              label="Let me answer by replying"
              hint="Reply links answer a run in one tap. Anyone with your mailbox can approve a run, so keep it private. Each works once, within 24 hours."
              checked={draft.email.replies}
              onChange={(replies) => edit('email', { replies })}
            />
            <Switch
              label="Send from a different mailbox"
              hint={view.serverMailbox ? `From ${view.serverMailbox.user} (.env.local).` : 'Enter a mailbox.'}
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
            {view.settings.ntfy.topic && draft.ntfy.topic !== view.settings.ntfy.topic && (
              <p className="text-[13px] leading-5 text-warn">Saving stops alerts on {view.settings.ntfy.topic}. Subscribe to {draft.ntfy.topic} in the ntfy app first.</p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <IconButton icon={Shuffle} onClick={() => edit('ntfy', { topic: newTopic() })} label="Make a private topic" tip="Make a private topic" />
              <span className="text-[13px] text-ink-400">Anyone who knows the topic can read it, and answer for you.</span>
            </div>
            <Switch
              label="Let me answer from the phone"
              hint="Buttons approve, decline, stop or answer. Each works once, within 24 hours."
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

        <section aria-label="Timing" className="space-y-5 border-t border-ink-700 pt-5 first:border-0 first:pt-0">
          <h3 className="text-[15px] font-semibold">Timing</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Wait before email and ntfy (seconds)">
              <input type="number" min={0} max={3600} required className={field} value={draft.delaySeconds} onChange={(event) => setDraft({ ...draft, delaySeconds: Number(event.target.value) })} />
            </Field>
            <Field label="Skip finished runs shorter than (minutes)">
              <input type="number" min={0} max={1440} step="any" required className={field} value={draft.minRunMinutes} onChange={(event) => setDraft({ ...draft, minRunMinutes: Number(event.target.value) })} />
            </Field>
          </div>
        </section>

        {Boolean(view.sent?.length) && (
          <section aria-label="Recently sent" className="border-t border-ink-700 pt-5">
            <h3 className="text-[15px] font-semibold">Recently sent</h3>
            <ul className="mt-2 divide-y divide-ink-700">
              {view.sent!.slice(0, 8).map((item) => {
                const Icon = item.ok ? Check : CircleAlert;
                return (
                  <li key={`${item.at}:${item.what}`} className="flex gap-3 py-2.5 text-[13px] leading-5">
                    <Icon size={16} aria-hidden className={`mt-0.5 shrink-0 ${item.ok ? 'text-accent-cool' : 'text-danger'}`} />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-ink-100">
                        {item.what} <span className={item.ok ? 'text-accent-cool' : 'text-danger'}>{item.ok ? 'Accepted' : 'Not sent'}</span>
                      </p>
                      <p className="break-words text-ink-400">
                        {item.by === 'email' ? 'Email' : 'ntfy'}, {new Date(item.at).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
                        {item.answer && `. ${item.answer}`}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-[13px] text-ink-400">Accepted: the server took it. Check spam.</p>
          </section>
        )}

        {(changed || result) && (
          <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-ink-700 bg-ink-850 px-1 py-3">
            <Button type="submit" tone="go" filled disabled={busy || !changed}>Save</Button>
            <Say result={result} />
          </div>
        )}
      </form>
    </div>
  );
}
