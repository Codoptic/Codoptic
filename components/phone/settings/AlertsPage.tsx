'use client';

import { useState } from 'react';
import { FlaskConical, KeyRound, Save, Trash2 } from 'lucide-react';
import { Button, Field, field, IconButton, Switch } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import { confirmWithPasskey } from '../connection';
import { changePage, PageState, readPage, Said, useReadPage } from './settingsApi';
import type { PageProps } from './SettingsScreen';

/** The laptop's alert choices as the phone reads them. Secrets are only whether they are set. */
interface AlertSettings {
  mac: { enabled: boolean; events: Events };
  delaySeconds: number;
  minRunMinutes: number;
  email: { enabled: boolean; to: string; replies: boolean; events: Events };
  ntfy: { enabled: boolean; server: string; topic: string; replies: boolean; events: Events };
}
interface Events { needsYou: boolean; finished: boolean; stuck: boolean; scheduleFailing: boolean; stillGoing: boolean }
interface AlertsView { settings: AlertSettings; has: { smtpPassword: boolean; ntfyToken: boolean }; canSendEmail: boolean; problem: string | null }

const EVENTS: Array<{ key: keyof Events; label: string; hint: string }> = [
  { key: 'needsYou', label: 'Needs you', hint: 'An approval, a question, or changes to review' },
  { key: 'finished', label: 'Finished', hint: 'A run ended or failed' },
  { key: 'stuck', label: 'Stuck', hint: 'The model has not answered for five minutes' },
  { key: 'scheduleFailing', label: 'Schedule failing', hint: 'A schedule failed several times in a row' },
  { key: 'stillGoing', label: 'Still going', hint: 'A run has been working for half an hour' },
];

/** Where and when alerts are sent. Switches save at once; the address and secrets save with their own buttons. */
export function AlertsPage({ live, onSaid }: PageProps) {
  const { loaded, reload, set } = useReadPage<AlertsView>('alerts');
  return (
    <PageState loaded={loaded} reload={reload}>
      {(view) => <AlertsForm view={view} live={live} onSaid={onSaid} onLocal={(next) => set((now) => ({ ...now, settings: next }))} />}
    </PageState>
  );
}

function AlertsForm({ view, live, onSaid, onLocal }: { view: AlertsView; live: boolean; onSaid: (result: ActResult) => void; onLocal: (next: AlertSettings) => void }) {
  const [settings, setSettings] = useState(view.settings);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mailPassword, setMailPassword] = useState('');
  const [token, setToken] = useState('');
  const [testing, setTesting] = useState<string | null>(null);

  /** Saves the whole choice set. A failed save goes back to what was saved, with the reason. */
  const saveNow = async (next: AlertSettings, secrets: { smtpPassword?: string; ntfyToken?: string } = {}) => {
    const before = settings;
    setSettings(next);
    onLocal(next);
    setBusy(true);
    setSaid(null);
    let result = await changePage('alerts', { do: 'save', settings: next, ...secrets });
    // Where alerts go decides who can answer them, so the Mac asks for the passkey first.
    if (!result.ok && result.code === 'confirm') {
      const refused = await confirmWithPasskey('alert-address');
      result = refused ? { ok: false, code: 'confirm', said: refused } : await changePage('alerts', { do: 'save', toolCallId: 'alert-address', settings: next, ...secrets });
    }
    setBusy(false);
    if (result.ok) {
      onSaid(result);
      return true;
    }
    setSettings(before);
    onLocal(before);
    setSaid(`Not saved. ${result.said}`);
    return false;
  };

  /** Saves the address list, then reads it back as the Mac stored it. Null: the box keeps what was typed. */
  const saveTo = async (to: string) => {
    if (!(await saveNow({ ...settings, email: { ...settings.email, to } }))) return null;
    setBusy(true);
    const read = await readPage<AlertsView>('alerts');
    setBusy(false);
    if (!read.ok) return null;
    setSettings(read.value.settings);
    onLocal(read.value.settings);
    return read.value.settings.email.to;
  };

  const setEvent = (channel: 'mac' | 'email' | 'ntfy', key: keyof Events, on: boolean) => {
    const next = { ...settings, [channel]: { ...settings[channel], events: { ...settings[channel].events, [key]: on } } };
    void saveNow(next);
  };

  const test = async (channel: 'mac' | 'email' | 'ntfy') => {
    setTesting(channel);
    setSaid(null);
    const result = await changePage('alerts', { do: 'test', channel });
    setTesting(null);
    if (result.ok) onSaid(result);
    else setSaid(result.said);
  };

  return (
    <div className="space-y-7">
      <Said text={view.problem ? `Alerts are not sent right now. ${view.problem}` : null} />
      <section aria-labelledby="email-alerts" className="space-y-3">
        <h2 id="email-alerts" className="text-[15px] font-medium text-ink-100">Email</h2>
        <Switch label="Email alerts" hint={settings.email.enabled ? 'On. Alerts are emailed after the delay.' : 'Off. No email is sent.'} checked={settings.email.enabled} disabled={!live || busy} onChange={(enabled) => void saveNow({ ...settings, email: { ...settings.email, enabled } })} />
        {settings.email.enabled && (
          <>
            <EmailTo key="to" value={settings.email.to} disabled={!live || busy} onSave={saveTo} />
            <div className="space-y-1">
              {EVENTS.map((event) => (
                <Switch key={event.key} label={event.label} hint={event.hint} checked={settings.email.events[event.key]} disabled={!live || busy} onChange={(on) => setEvent('email', event.key, on)} />
              ))}
            </div>
          </>
        )}
        {settings.email.enabled && (
          <>
            <SecretRow label="Mail password" set={view.has.smtpPassword} value={mailPassword} onChange={setMailPassword} disabled={!live || busy} onSave={async () => { if (await saveNow(settings, { smtpPassword: mailPassword })) setMailPassword(''); }} onClear={() => void saveNow(settings, { smtpPassword: '' })} />
            <IconButton icon={FlaskConical} className="!h-11 !w-11" disabled={!live || testing !== null || !view.canSendEmail} busy={testing === 'email'} onClick={() => void test('email')} label="Send a test email" tip="Send a test email" />
          </>
        )}
      </section>

      <section aria-labelledby="ntfy-alerts" className="space-y-3">
        <h2 id="ntfy-alerts" className="text-[15px] font-medium text-ink-100">Phone notifications (ntfy)</h2>
        <Switch label="ntfy alerts" hint={settings.ntfy.enabled ? 'On. Alerts go to your ntfy topic.' : 'Off. Nothing is sent to ntfy.'} checked={settings.ntfy.enabled} disabled={!live || busy} onChange={(enabled) => void saveNow({ ...settings, ntfy: { ...settings.ntfy, enabled } })} />
        {settings.ntfy.enabled && (
          <>
            <TopicRow value={settings.ntfy.topic} disabled={!live || busy} onSave={(topic) => saveNow({ ...settings, ntfy: { ...settings.ntfy, topic } })} />
            <div className="space-y-1">
              {EVENTS.map((event) => (
                <Switch key={event.key} label={event.label} hint={event.hint} checked={settings.ntfy.events[event.key]} disabled={!live || busy} onChange={(on) => setEvent('ntfy', event.key, on)} />
              ))}
            </div>
          </>
        )}
        {settings.ntfy.enabled && (
          <>
            <SecretRow label="ntfy token" set={view.has.ntfyToken} value={token} onChange={setToken} disabled={!live || busy} onSave={async () => { if (await saveNow(settings, { ntfyToken: token })) setToken(''); }} onClear={() => void saveNow(settings, { ntfyToken: '' })} />
            <IconButton icon={FlaskConical} className="!h-11 !w-11" disabled={!live || testing !== null || !settings.ntfy.enabled} busy={testing === 'ntfy'} onClick={() => void test('ntfy')} label="Send a test to ntfy" tip="Send a test to ntfy" />
          </>
        )}
      </section>

      <section aria-labelledby="mac-alerts" className="space-y-2">
        <h2 id="mac-alerts" className="text-[15px] font-medium text-ink-100">This Mac</h2>
        <Switch label="Alerts on this Mac" hint={settings.mac.enabled ? 'On. Shown on the Mac’s screen.' : 'Off. The Mac stays quiet.'} checked={settings.mac.enabled} disabled={!live || busy} onChange={(enabled) => void saveNow({ ...settings, mac: { ...settings.mac, enabled } })} />
        {settings.mac.enabled && (
          <>
            <div className="space-y-1">
              {EVENTS.map((event) => (
                <Switch key={event.key} label={event.label} hint={event.hint} checked={settings.mac.events[event.key]} disabled={!live || busy} onChange={(on) => setEvent('mac', event.key, on)} />
              ))}
            </div>
            <IconButton icon={FlaskConical} className="!h-11 !w-11" disabled={!live || testing !== null} busy={testing === 'mac'} onClick={() => void test('mac')} label="Send a test to this Mac" tip="Send a test to this Mac" />
          </>
        )}
      </section>

      <Said text={said} />
    </div>
  );
}

function EmailTo({ value, disabled, onSave }: { value: string; disabled: boolean; onSave: (to: string) => Promise<string | null> }) {
  const [draft, setDraft] = useState(value);
  const save = async () => {
    const sent = draft.trim();
    const stored = await onSave(sent);
    // Only a saved list replaces what was typed, and not what was typed since.
    if (stored !== null) setDraft((now) => (now.trim() === sent ? stored : now));
  };
  return (
    <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Field label="Send alerts to">
        <input type="text" inputMode="email" autoComplete="email" autoCapitalize="off" spellCheck={false} value={draft} onChange={(event) => setDraft(event.target.value)} className={`${field} min-h-11`} />
      </Field>
      <p className="text-[13px] leading-5 text-ink-400">Separate several addresses with commas. Any of them can answer.</p>
      <Button type="submit" className="min-h-11" disabled={disabled || draft.trim() === value}>Save addresses</Button>
    </form>
  );
}

function TopicRow({ value, disabled, onSave }: { value: string; disabled: boolean; onSave: (topic: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(value);
  return (
    <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void onSave(draft.trim()); }}>
      <Field label="Topic (at least 24 letters or digits)">
        <input autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={draft} onChange={(event) => setDraft(event.target.value)} className={`${field} min-h-11`} />
      </Field>
      <p className="text-[13px] leading-5 text-ink-400">Anyone who knows the topic can read your alerts. Keep it private.</p>
      <Button type="submit" className="min-h-11" disabled={disabled || draft.trim() === value}>Save topic</Button>
    </form>
  );
}

/** A secret is only ever replaced or removed. Its value is never shown. */
function SecretRow({ label, set, value, onChange, disabled, onSave, onClear }: { label: string; set: boolean; value: string; onChange: (value: string) => void; disabled: boolean; onSave: () => void | Promise<void>; onClear: () => void }) {
  return (
    <div className="space-y-2">
      <p className="text-base text-ink-100">{label}: <span className="text-ink-400">{set ? 'set' : 'not set'}</span></p>
      <Field label={set ? `Replace the ${label.toLowerCase()}` : `Enter the ${label.toLowerCase()}`}>
        <input type="password" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={value} onChange={(event) => onChange(event.target.value)} className={`${field} min-h-11`} />
      </Field>
      <div className="flex gap-2">
        <IconButton icon={set ? KeyRound : Save} tone="go" className="!h-11 !w-11" disabled={disabled || !value} onClick={() => void onSave()} label={set ? `Replace the ${label.toLowerCase()}` : `Save the ${label.toLowerCase()}`} tip={set ? `Replace the ${label.toLowerCase()}` : `Save the ${label.toLowerCase()}`} />
        {set && <IconButton icon={Trash2} tone="stop" className="!h-11 !w-11" disabled={disabled} onClick={onClear} label={`Remove the ${label.toLowerCase()}`} tip={`Remove the ${label.toLowerCase()}`} />}
      </div>
    </div>
  );
}
