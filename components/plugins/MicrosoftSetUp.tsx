'use client';

import { Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, ErrorLine, Switch } from '@/components/ui';
import { Field, field } from '@/components/ui/Field';
import { APPS, MICROSOFT_APPS, type MicrosoftAppId } from '@/lib/microsoft/scopes';
import { NOT_TRIED, cardLine, cardState } from '@/lib/microsoft/cardState';
import { call } from './googleClient';
import { MICROSOFT_ROUTE, useMicrosoftStatus, type MicrosoftStatus } from './microsoftClient';
import { openSignInTab, pointTab } from './openTab';

const ENTRA = 'https://entra.microsoft.com/';

/** The apps' switch hints. Channels name the administrator; an app that needs a new sign-in says so. */
const HINT: Partial<Record<MicrosoftAppId, string>> = {
  channels: 'Needs an administrator at your work organisation to allow Teams channels. Until then it stays off.',
  files: 'Reads OneDrive and SharePoint. Changing a file asks each time.',
  mail: 'Reads and drafts mail. Sending asks each time.',
};

/**
 * The set-up sheet for Microsoft 365, beside the card. It shares the Google card's primitives (Dialog, Switch, ErrorLine, call, the sign-in
 * tab); its words and its states are Microsoft's own (lib/microsoft/cardState.ts). Each switch is off until the person turns it on.
 */
export function MicrosoftSetUp({ onState }: { onState?: (patch: { waiting?: boolean }) => void }) {
  const { status, problem, setProblem, load } = useMicrosoftStatus();
  const [clientId, setClientId] = useState('');
  const [tenant, setTenant] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  // Set when Connect has opened the browser; cleared when it fails, or when the page shows a result.
  const [waitingHere, setWaitingHere] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = (app: MicrosoftAppId) => status?.apps?.[app] === true;

  const act = async (name: string, body: Record<string, unknown>, after?: (data: MicrosoftStatus & { url?: string }) => void) => {
    setBusy(name);
    setError(null);
    const reply = await call<MicrosoftStatus & { url?: string }>(MICROSOFT_ROUTE, body);
    setBusy(null);
    if (!reply.ok) {
      setError(reply.error);
      return;
    }
    after?.(reply.data);
    await load();
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    void act('save', { do: 'client', clientId, tenant });
  };

  const connect = () => {
    // The tab is opened inside the press, so the browser counts it as the person's own click.
    const tab = openSignInTab();
    setBusy('connect');
    setWaitingHere(true);
    onState?.({ waiting: true });
    void call<MicrosoftStatus & { url?: string }>(MICROSOFT_ROUTE, { do: 'connect' }).then((reply) => {
      setBusy(null);
      if (!reply.ok || !reply.data.url) {
        setWaitingHere(false);
        onState?.({ waiting: false });
        setError(reply.ok ? 'Microsoft did not give a sign-in page. Try again.' : reply.error);
        tab?.close();
        return;
      }
      if (!pointTab(tab, reply.data.url)) setLink(reply.data.url);
      void load();
    });
  };

  const setApp = (app: MicrosoftAppId, value: boolean) => {
    const apps = Object.fromEntries(APPS.map((name) => [name, name === app ? value : on(name)])) as Record<MicrosoftAppId, boolean>;
    void act(`app-${app}`, { do: 'apps', apps });
  };

  const waiting = waitingHere && status?.connected !== true && !status?.lastFailure;
  const state = status ? cardState({ configured: status.configured, connected: status.connected, ended: status.ended, lastFailure: status.lastFailure, account: status.account, needsSignIn: status.needsSignIn }) : undefined;

  return (
    <div className="flex flex-col gap-5 text-sm text-ink-200">
      <p role="note" className="rounded-md border border-warn/40 bg-ink-950 p-3 text-[13px] leading-5 text-warn">
        {NOT_TRIED}
      </p>
      {status && <p className="text-[13px] font-medium text-ink-100">{cardLine({ configured: status.configured, connected: status.connected, ended: status.ended, lastFailure: status.lastFailure, account: status.account, needsSignIn: status.needsSignIn })}</p>}
      <ErrorLine message={error ?? problem ?? (!status?.connected ? status?.lastFailure : undefined)} onRetry={problem ? () => void load() : undefined} />

      <section aria-labelledby="ms-steps" className="flex flex-col gap-2">
        <h3 id="ms-steps" className="text-[13px] font-semibold text-ink-100">Set up an app in Microsoft Entra</h3>
        <ol className="list-decimal space-y-1 pl-5 text-[13px] leading-5 text-ink-300">
          <li>Open <a className="underline" href={ENTRA} target="_blank" rel="noreferrer noopener">Microsoft Entra admin centre</a> and choose App registrations, then New registration.</li>
          <li>Give it a name. For personal Microsoft accounts too, choose “Accounts in any organisational directory and personal Microsoft accounts”.</li>
          <li>Open Authentication, Add a platform, Mobile and desktop applications, and tick <code className="text-ink-100">http://localhost</code> as the redirect address.</li>
          <li>In Authentication, set “Allow public client flows” to Yes. No client secret is needed.</li>
          <li>In API permissions, add the delegated permissions for the apps you want: Mail.ReadWrite and Mail.Send; Calendars.ReadWrite; Chat.Read and ChatMessage.Send; ChannelMessage.Read.All (an administrator must allow it); Files.ReadWrite and Sites.Read.All; User.Read.</li>
          <li>Copy the Application (client) ID from the app’s Overview page and paste it below.</li>
        </ol>
      </section>

      <form onSubmit={save} className="flex flex-col gap-3">
        <Field label="Application (client) ID">
          <input className={field} value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} placeholder="00000000-0000-0000-0000-000000000000" />
        </Field>
        <Field label="Tenant ID or domain (leave empty for work and personal accounts)">
          <input className={field} value={tenant} onChange={(e) => setTenant(e.target.value)} autoComplete="off" spellCheck={false} />
        </Field>
        <div>
          <Button type="submit" filled busy={busy === 'save'} disabled={clientId.trim().length < 10}>Save the app</Button>
        </div>
      </form>

      <section aria-labelledby="ms-sign-in" className="flex flex-col gap-2">
        <h3 id="ms-sign-in" className="text-[13px] font-semibold text-ink-100">Sign in</h3>
        <div className="flex flex-wrap gap-2">
          <Button filled busy={busy === 'connect' || waiting} disabled={!status?.configured || waiting} onClick={connect}>{status?.connected ? 'Sign in again' : 'Connect Microsoft 365'}</Button>
          {status?.connected && <Button icon={Trash2} onClick={() => void act('disconnect', { do: 'disconnect' })} busy={busy === 'disconnect'}>Disconnect</Button>}
        </div>
        {link && <p className="text-[13px]">Open this page to sign in: <a className="underline" href={link} target="_blank" rel="noreferrer noopener">Microsoft sign-in</a></p>}
        {waiting && <p role="status" className="text-[13px] text-ink-400">Finish the sign-in in the browser, then come back here.</p>}
      </section>

      <section aria-labelledby="ms-apps" className="flex flex-col gap-1">
        <h3 id="ms-apps" className="text-[13px] font-semibold text-ink-100">Apps</h3>
        {APPS.map((app) => (
          <div key={app} className="flex flex-col">
            <Switch label={MICROSOFT_APPS[app].label} hint={HINT[app]} checked={on(app)} disabled={busy !== null} onChange={(value) => setApp(app, value)} />
            {status?.needsSignIn?.includes(app) && on(app) && <span className="pl-1 text-[13px] text-warn">Needs a new sign-in: use Sign in again to allow it.</span>}
          </div>
        ))}
      </section>

      <section aria-labelledby="ms-use" className="flex flex-col gap-1">
        <h3 id="ms-use" className="text-[13px] font-semibold text-ink-100">Where it is used</h3>
        <Switch label="Tic uses Microsoft 365" checked={status?.use?.tic === true} disabled={busy !== null || !status?.connected} onChange={(value) => void act('tic', { do: 'use', tic: value })} />
        <Switch label="Code uses Microsoft 365" hint="Code sends what it reads to the model you use in the chat." checked={status?.use?.code === true} disabled={busy !== null || !status?.connected} onChange={(value) => void act('code', { do: 'use', code: value })} />
      </section>
    </div>
  );
}
