'use client';

import { ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button, ErrorLine, IconButton, Switch } from '@/components/ui';
import { Field, field } from '@/components/ui/Field';
import { APPS, GOOGLE_APPS, type AppId } from '@/lib/google/scopes';
import { appHint, cardLine, cardState } from '@/lib/google/cardState';
import { call, GOOGLE_ROUTE, useGoogleStatus } from './googleClient';

const CONSOLE = 'https://console.cloud.google.com/';
const LIBRARY = 'https://console.cloud.google.com/apis/library';
const CONSENT = 'https://console.cloud.google.com/apis/credentials/consent';
const CREDENTIALS = 'https://console.cloud.google.com/apis/credentials';

/** The APIs to turn on, one per app. Each name has its own copy button. */
const API_NAMES: Array<[AppId, string]> = [
  ['gmail', 'Gmail API'],
  ['calendar', 'Google Calendar API'],
  ['drive', 'Google Drive API'],
  ['docs', 'Google Docs API'],
  ['sheets', 'Google Sheets API'],
  ['slides', 'Google Slides API'],
];

const APP_HINTS: Partial<Record<AppId, string>> = {
  files: 'Creates new documents, sheets and slides, and changes files Codoptic made or you picked.',
  docs: 'Reads Google Docs. Turn on the Docs API too.',
  sheets: 'Reads Google Sheets. Turn on the Sheets API too.',
  slides: 'Reads Google Slides. Turn on the Slides API too.',
};

const field$ = `${field} min-h-11`;

/** A value someone copies into Google Cloud. The word "Copied" is read out, and it clears after a moment. */
export function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono text-[13px] text-ink-100">{value}</span>
      <button type="button" onClick={() => void copy()} aria-label={`Copy ${label}`} className="ui-target min-h-9 rounded-md border border-ink-600 px-2.5 text-[13px] text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  );
}

function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="rounded-sm text-accent underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
      {children}
    </a>
  );
}

/** The steps for someone who has never opened Google Cloud. Each step is one line, with its link and its copy buttons. */
function SetUpSteps() {
  return (
    <ol className="list-decimal space-y-2 pl-5 text-[15px] leading-6 text-ink-200 marker:text-ink-400" aria-label="Steps to register a Google app once">
      <li>Open <Link href={CONSOLE}>Google Cloud console</Link> and create a project, or choose one.</li>
      <li>
        Turn on each API for the apps you switch on below, at <Link href={LIBRARY}>the API library</Link>:
        <ul className="mt-1 space-y-1 pl-1">
          {API_NAMES.map(([app, name]) => (
            <li key={app} className="list-none">
              <CopyValue value={name} label={name} />
            </li>
          ))}
        </ul>
      </li>
      <li>
        Set up the <Link href={CONSENT}>OAuth consent screen</Link>, named <CopyValue value="Codoptic" label="app name" />. Internal suits a Google Workspace account. Testing suits a personal one, where Google ends the sign-in every 7 days.
      </li>
      <li>On a Testing app, add your own address under test users.</li>
      <li>
        Create a client at <Link href={CREDENTIALS}>Credentials</Link>: OAuth client ID, type Desktop app. Paste its client ID and client secret below.
      </li>
    </ol>
  );
}

/**
 * The whole Google set-up for this Mac: the state, the switches for Tic and Code, one switch for each app, the steps, the client, and
 * Connect, Check, and Disconnect. Used by the Google card's sheet on the Plugins page and by Tic's Connections.
 */
export function GoogleSetUp({ live = true, onState, onStatus }: { live?: boolean; onState?: (patch: { waiting?: boolean; unreachable?: boolean }) => void; onStatus?: () => void }) {
  const { status, problem, setProblem, load } = useGoogleStatus();
  // Every status the sheet reads is told to its card, so both show the same sign-in (V5_E point 4).
  useEffect(() => {
    if (status) onStatus?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new status is reported
  }, [status]);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);

  // Coming back to this window after the sign-in page reads the result again.
  useEffect(() => {
    if (!signIn) return;
    const look = () => void load();
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, [signIn, load]);

  const run = async (body: Record<string, unknown>, done?: string) => {
    setBusy(true);
    setProblem(null);
    setNote(null);
    const reply = await call(GOOGLE_ROUTE, body);
    setBusy(false);
    if (!reply.ok) return setProblem(reply.error);
    if (done) setNote(done);
    await load();
  };

  const saveClient = async (event: FormEvent) => {
    event.preventDefault();
    const secret = clientSecret;
    setClientSecret('');
    await run({ do: 'client', clientId: clientId.trim(), clientSecret: secret.trim() }, 'Saved. Now connect.');
  };

  const connect = async () => {
    setBusy(true);
    setProblem(null);
    setNote(null);
    setUnreachable(false);
    const reply = await call<{ url: string }>(GOOGLE_ROUTE, { do: 'connect' });
    setBusy(false);
    if (!reply.ok) return setProblem(reply.error);
    // The address holds no secret: it is Google's sign-in page. Only the apps switched on are asked for.
    window.open(reply.data.url, '_blank', 'noopener');
    setSignIn(reply.data.url);
    onState?.({ waiting: true });
    setNote('Finish signing in on the Google tab. This updates when you come back.');
  };

  const check = async () => {
    setBusy(true);
    setProblem(null);
    const reply = await call<{ reachable: boolean; ended: boolean }>(GOOGLE_ROUTE, { do: 'check' });
    setBusy(false);
    if (!reply.ok) return setProblem(reply.error);
    setUnreachable(!reply.data.reachable);
    onState?.({ unreachable: !reply.data.reachable });
    if (!reply.data.reachable) setNote(null);
    await load();
  };

  const disconnect = async () => {
    setBusy(true);
    setProblem(null);
    setSignIn(null);
    onState?.({ waiting: false });
    const reply = await call<{ revoked: boolean }>(GOOGLE_ROUTE, { do: 'disconnect' });
    setBusy(false);
    if (!reply.ok) return setProblem(reply.error);
    setNote(reply.data.revoked ? 'Disconnected. Google has ended the sign-in.' : 'Disconnected here. Google did not confirm. Remove Codoptic from your Google account permissions too.');
    await load();
  };

  // Each switch changes only its own setting; the next connect asks Google only for the apps that are new.
  const setApp = (app: AppId, on: boolean) => run({ do: 'apps', apps: { ...(status?.apps ?? {}), [app]: on } });
  const setUse = (which: 'tic' | 'code', on: boolean) => run({ do: 'use', [which]: on });

  const disabled = !live || busy;
  const waiting = signIn !== null && !status?.connected;
  const state = status ? cardState({ ...status, waiting, unreachable, needsSignIn: status.needsSignIn }) : undefined;
  const connected = status?.connected === true;

  return (
    <div className="space-y-5">
      <section aria-labelledby="google-state" className="space-y-3">
        <h3 id="google-state" className="text-[15px] font-semibold text-ink-100">Sign-in</h3>
        {status ? (
          <p role="status" className="text-[15px] leading-6 text-ink-200">
            {cardLine({ ...status, waiting, unreachable })}
          </p>
        ) : (
          <p role="status" className="text-[15px] text-ink-400">Checking Google…</p>
        )}
        {state === 'needs_sign_in' && <p className="text-[13px] leading-5 text-ink-300">Google has not allowed the new app yet. The apps that already work keep working.</p>}
        {status?.mayEnd && connected && <p className="text-[13px] leading-5 text-ink-300">This sign-in is seven days old. On a Testing app, Google may end it: sign in again when Codoptic says it cannot reach Google.</p>}
        <div className="flex flex-wrap gap-2">
          <Button icon={ExternalLink} tone="go" className="min-h-11" disabled={disabled || !status?.configured} onClick={() => void connect()}>
            {connected ? 'Sign in again' : 'Sign in to Google'}
          </Button>
          <IconButton icon={RefreshCw} className="!h-11 !w-11" disabled={disabled} label="Check again" tip="Check the sign-in with Google" onClick={() => void check()} />
          {connected && <Button tone="stop" icon={Trash2} className="min-h-11" disabled={disabled} onClick={() => void disconnect()}>Disconnect</Button>}
        </div>
        {signIn && !connected && (
          <a href={signIn} target="_blank" rel="noopener noreferrer" className="ui-target inline-flex min-h-11 items-center text-[15px] font-semibold text-accent underline underline-offset-2">
            Open the Google sign-in page
          </a>
        )}
        {note && <p role="status" className="text-[13px] leading-5 text-ink-300">{note}</p>}
        <ErrorLine message={problem} />
      </section>

      {connected && (
        <fieldset className="space-y-2" disabled={disabled}>
          <legend className="text-[15px] font-semibold text-ink-100">Used by</legend>
          <Switch label="Use in Tic" hint="Tic reads Google with its own model, on this Mac." checked={status.use?.tic === true} onChange={(on) => void setUse('tic', on)} />
          <Switch label="Use in Code" hint="Code sends what it reads to the model you use in the chat." checked={status.use?.code === true} onChange={(on) => void setUse('code', on)} />
        </fieldset>
      )}

      {status && (
        <fieldset className="space-y-2" disabled={disabled}>
          <legend className="text-[15px] font-semibold text-ink-100">Apps</legend>
          <p className="text-[13px] leading-5 text-ink-400">Each switch is separate. Turning one on asks Google only for that app.</p>
          {APPS.map((app) => {
            return (
              <Switch
                key={app}
                label={GOOGLE_APPS[app].label}
                hint={appHint({ connected, needsSignIn: status.needsSignIn }, app, APP_HINTS[app])}
                checked={status.apps?.[app] === true}
                onChange={(on) => void setApp(app, on)}
              />
            );
          })}
        </fieldset>
      )}

      <section aria-labelledby="google-steps" className="space-y-3">
        <h3 id="google-steps" className="text-[15px] font-semibold text-ink-100">Register a Google app, once</h3>
        <SetUpSteps />
        <form onSubmit={(event) => void saveClient(event)} className="space-y-3">
          <Field label="Client ID">
            <input autoComplete="off" spellCheck={false} value={clientId} onChange={(event) => setClientId(event.target.value)} className={field$} />
          </Field>
          <Field label="Client secret">
            <input type="password" autoComplete="off" spellCheck={false} value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} className={field$} />
          </Field>
          <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={disabled || !clientId.trim() || !clientSecret.trim()}>Save client</Button>
        </form>
      </section>
    </div>
  );
}
