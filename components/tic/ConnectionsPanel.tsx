'use client';

import { ExternalLink, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, ErrorLine, IconButton, Switch } from '@/components/ui';
import { Field, field } from '@/components/ui/Field';
import type { EmailCounts, EmailStatus } from '@/lib/tic/channels/email';
import type { TelegramStatus } from '@/lib/tic/channels/telegram';
import type { StandingRule } from '@/lib/tic/policy';
import type { TicProfile, TicSettings } from '@/lib/tic/types';
import { EmptyNote, Heading, type Act } from './shared';

const TELEGRAM = '/api/tic/telegram';
const EMAIL = '/api/tic/email';
const GOOGLE = '/api/tic/google';

export interface ConnectionsPanelProps {
  tic: TicProfile;
  settings: TicSettings;
  rules: StandingRule[];
  /** True on the Mac page. The phone cannot set up Telegram, email, Google or the model. */
  mac: boolean;
  live: boolean;
  act: Act;
}

type Reply<T> = { ok: true; data: T } | { ok: false; error: string };

/** One request to a Mac route. Secrets travel in the body only, never in the address. */
async function call<T>(path: string, body?: Record<string, unknown>): Promise<Reply<T>> {
  let response: Response;
  try {
    response = await fetch(path, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' }
      : { cache: 'no-store' });
  } catch {
    return { ok: false, error: "Can't reach this Mac just now. Nothing was changed." };
  }
  const data = (await response.json().catch(() => null)) as (Partial<T> & { error?: string }) | null;
  if (!response.ok || !data) return { ok: false, error: data?.error ?? 'This Mac did not answer. Nothing was changed.' };
  return { ok: true, data: data as T };
}

const TELEGRAM_STATE: Record<TelegramStatus['state'], string> = {
  off: 'Off',
  running: 'Running',
  bad_token: 'Telegram did not accept the token. Paste it again.',
  conflict: 'Another copy is already reading this bot. Stop that copy, then try again.',
  offline: "Can't reach Telegram just now.",
  stopped: 'Stopped',
};

const MAIL_STATE: Record<EmailStatus['state'], string> = {
  off: 'Off',
  running: 'Running',
  stopped: 'Stopped',
  problem: 'Has a problem',
};

const COUNT_LABELS: Array<[keyof EmailCounts, string]> = [
  ['fromOwner', 'Mail from you'],
  ['replied', 'Replies sent'],
  ['held', 'Held by the hourly limit'],
  ['failed', 'Could not be sent'],
  ['fromOthers', 'From others, not answered'],
  ['unverified', 'Not confirmed as yours'],
  ['automatic', 'Automatic mail'],
  ['own', "Tic's own mail"],
];

interface GoogleStatus {
  configured: boolean;
  connected: boolean;
  email?: string;
}

const clock = (at: number) => new Date(at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });

/** The Mac-only sections load their own state. A failed read says so, in plain words. */
function useRoute<T>(path: string, enabled: boolean) {
  const [state, setState] = useState<T | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = async () => {
    const reply = await call<T>(path);
    if (reply.ok) { setState(reply.data); setProblem(null); } else setProblem(reply.error);
  };
  useEffect(() => {
    if (enabled) void load();
    // Loads once for this Mac page; the sections reload themselves after each change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, path]);
  return { state, problem, setProblem, load };
}

export function ConnectionsPanel({ tic, settings, rules, mac, live, act }: ConnectionsPanelProps) {
  const [appleBusy, setAppleBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [ruleBusy, setRuleBusy] = useState<string | null>(null);

  const turnOn = async (change: { apple: { on: boolean } } | { mac: { on: boolean } }) => {
    setAppleBusy(true);
    setNotice(null);
    const reply = await act({ do: 'settings', tic: tic.id, change });
    setAppleBusy(false);
    if (!reply.ok) setNotice(reply.error);
  };

  const removeRule = async (rule: StandingRule) => {
    setRuleBusy(`${rule.tool}\n${rule.target}`);
    setNotice(null);
    const reply = await act({ do: 'rule.remove', tic: tic.id, tool: rule.tool, target: rule.target });
    setRuleBusy(null);
    if (!reply.ok) setNotice(reply.error);
  };

  return (
    <section aria-label="Connections" className="space-y-6 border-t border-ink-700 pt-6">
      <section className="space-y-3" aria-labelledby="apple-heading">
        <Heading id="apple-heading">Apple apps</Heading>
        <div className="min-h-11">
          <Switch
            label="Use Apple apps on this Mac"
            hint="Calendar, Reminders, Contacts, Notes and Mail. macOS asks your permission for each app the first time Tic uses it. To change that later, open System Settings, Privacy & Security, then Automation."
            checked={settings.apple?.on === true}
            disabled={!live || appleBusy}
            onChange={(on) => void turnOn({ apple: { on } })}
          />
        </div>
        <div className="min-h-11">
          <Switch
            label="Use any app on this Mac"
            hint="Tic can look at open apps and type in them, and asks before it presses anything. It uses the permissions you give Codoptic under Settings, Mac apps. Password managers, banking apps and System Settings stay blocked."
            checked={settings.mac?.on === true}
            disabled={!live || appleBusy}
            onChange={(on) => void turnOn({ mac: { on } })}
          />
        </div>
        {notice && <ErrorLine message={notice} />}
      </section>

      <section className="space-y-3" aria-labelledby="rules-heading">
        <Heading id="rules-heading">Allowed without asking</Heading>
        <p className="text-[13px] leading-5 text-ink-400">Tic does these without asking first. Remove one and Tic asks again next time.</p>
        {rules.length === 0 ? (
          <EmptyNote>Nothing yet. An approval you choose to remember shows here.</EmptyNote>
        ) : (
          <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
            {rules.map((rule) => (
              <li key={`${rule.tool}\n${rule.target}`} className="flex items-center gap-2 py-1 pl-4 pr-1">
                <span className="min-w-0 flex-1 py-2">
                  <span className="block break-all font-mono text-[13px] text-ink-300">{rule.tool}</span>
                  <span className="block break-words text-[15px] leading-6 text-ink-100">{rule.target}</span>
                </span>
                <IconButton
                  icon={Trash2}
                  label={`Remove: ${rule.tool} ${rule.target}`}
                  tip="Remove"
                  tone="stop"
                  className="!h-11 !w-11 shrink-0"
                  disabled={!live || ruleBusy !== null}
                  onClick={() => void removeRule(rule)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {mac ? (
        <>
          <TelegramSection live={live} />
          <EmailSection live={live} />
          <GoogleSection live={live} />
          <ModelSection tic={tic} settings={settings} live={live} act={act} />
        </>
      ) : (
        <p className="text-[15px] leading-6 text-ink-300">Set up Telegram, email and Google on your Mac.</p>
      )}
    </section>
  );
}

function TelegramSection({ live }: { live: boolean }) {
  const route = useRoute<TelegramStatus>(TELEGRAM, true);
  const [token, setToken] = useState('');
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const status = route.state;

  const saveToken = async (event: FormEvent) => {
    event.preventDefault();
    const value = token.trim();
    // Cleared as soon as it is taken, so it does not sit in the box.
    setToken('');
    if (!value) return;
    setBusy(true);
    route.setProblem(null);
    setDone(null);
    const reply = await call<{ username?: string }>(TELEGRAM, { do: 'token', token: value });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    setDone(reply.data.username ? `Saved. The bot is @${reply.data.username}.` : 'Saved.');
    await route.load();
  };

  const pair = async () => {
    setBusy(true);
    route.setProblem(null);
    const reply = await call<{ code: string; expiresAt: number }>(TELEGRAM, { do: 'pair' });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    setPairing({ code: reply.data.code, expiresAt: reply.data.expiresAt });
    await route.load();
  };

  const remove = async () => {
    setBusy(true);
    const reply = await call(TELEGRAM, { do: 'remove' });
    setBusy(false);
    setPairing(null);
    setDone(null);
    if (!reply.ok) return route.setProblem(reply.error);
    await route.load();
  };

  const disabled = !live || busy;
  return (
    <section className="space-y-3" aria-labelledby="telegram-heading">
      <Heading id="telegram-heading">Telegram</Heading>
      {!status ? (
        <p className="text-[15px] text-ink-300">{route.problem ? '' : 'Checking Telegram.'}</p>
      ) : !status.configured ? (
        <p className="text-[15px] text-ink-300">Not set up yet.</p>
      ) : (
        <div className="space-y-1 text-[15px] leading-6 text-ink-200">
          {status.username && <p>Bot: @{status.username}</p>}
          <p role="status">Status: {TELEGRAM_STATE[status.state]}</p>
          <p>{status.paired ? 'Your chat is paired.' : 'Not paired yet. Get a pairing code below.'}</p>
          {status.lastError && <p className="text-warn">{status.lastError}</p>}
        </div>
      )}
      <ol className="list-decimal space-y-1 pl-5 text-[15px] leading-6 text-ink-200 marker:text-ink-400">
        <li>In Telegram, open @BotFather.</li>
        <li>Send /newbot and answer its questions.</li>
        <li>Copy the token BotFather gives you.</li>
        <li>Paste it below.</li>
      </ol>
      <form onSubmit={(event) => void saveToken(event)} className="flex items-end gap-2">
        <Field label="Bot token" className="min-w-0 flex-1">
          <input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(event) => setToken(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={disabled || !token.trim()}>Save token</Button>
      </form>
      {done && <p role="status" className="text-[13px] text-ink-300">{done}</p>}
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" disabled={disabled || !status?.configured} onClick={() => void pair()}>
          {status?.paired ? 'Get a new pairing code' : 'Get a pairing code'}
        </Button>
        <Button tone="stop" icon={Trash2} className="min-h-11" disabled={disabled || !status?.configured} onClick={() => void remove()}>Remove Telegram</Button>
      </div>
      {pairing && (
        <div className="space-y-2 rounded-2xl border border-ink-600 p-4">
          <p className="text-[13px] text-ink-300">Valid until {clock(pairing.expiresAt)}.</p>
          <p className="select-all font-mono text-[28px] font-semibold leading-9 tracking-[0.15em] text-ink-100">{pairing.code}</p>
          <p className="text-[15px] leading-6 text-ink-200">Send this code to your bot.</p>
          {status?.username && (
            <a href={`https://t.me/${encodeURIComponent(status.username)}?start=${encodeURIComponent(pairing.code)}`} target="_blank" rel="noreferrer noopener" className="ui-target inline-flex min-h-11 items-center text-[15px] font-semibold text-accent underline underline-offset-2">
              Or open the bot and press Start
            </a>
          )}
        </div>
      )}
      <ErrorLine message={route.problem} />
    </section>
  );
}

function EmailSection({ live }: { live: boolean }) {
  const route = useRoute<EmailStatus>(EMAIL, true);
  const [address, setAddress] = useState('');
  const [password, setPassword] = useState('');
  const [ownerAddress, setOwnerAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const status = route.state;

  // Fills the addresses from what is saved, but never over something typed.
  useEffect(() => {
    if (status?.address) setAddress((now) => now || status.address || '');
    if (status?.ownerAddress) setOwnerAddress((now) => now || status.ownerAddress || '');
  }, [status]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const secret = password;
    setPassword('');
    setBusy(true);
    route.setProblem(null);
    const reply = await call<{ status: EmailStatus }>(EMAIL, { do: 'setup', address: address.trim(), password: secret, ownerAddress: ownerAddress.trim() });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    await route.load();
  };

  const remove = async () => {
    setBusy(true);
    const reply = await call(EMAIL, { do: 'remove' });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    await route.load();
  };

  const disabled = !live || busy;
  return (
    <section className="space-y-3" aria-labelledby="email-heading">
      <Heading id="email-heading">Email</Heading>
      <div className="space-y-1 text-[13px] leading-5 text-ink-300">
        <p>For Gmail: create a new Google account for Tic. Turn on 2-Step Verification, then create an app password at <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer" className="rounded-sm text-accent underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">myaccount.google.com/apppasswords</a>.</p>
        <p>Paste that app password below, not your normal password.</p>
      </div>
      <form onSubmit={(event) => void save(event)} className="space-y-3">
        <Field label="Tic's email address">
          <input type="email" autoComplete="off" value={address} onChange={(event) => setAddress(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Field label="App password">
          <input type="password" autoComplete="off" spellCheck={false} value={password} onChange={(event) => setPassword(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Field label="Your own email address">
          <input type="email" autoComplete="off" value={ownerAddress} onChange={(event) => setOwnerAddress(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={disabled || !address.trim() || !password || !ownerAddress.trim()}>Save and start</Button>
      </form>
      {status && (
        status.configured ? (
          <div className="space-y-2">
            <p role="status" className="text-[15px] leading-6 text-ink-200">
              Status: {MAIL_STATE[status.state]}{status.problem ? `. ${status.problem}` : ''}
            </p>
            <p className="text-[13px] text-ink-300">Replies this hour: {status.repliesThisHour} of {status.replyLimit}</p>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[15px] leading-6">
              {COUNT_LABELS.map(([key, label]) => (
                <div key={key} className="contents">
                  <dt className="text-ink-300">{label}</dt>
                  <dd className="text-right tabular-nums text-ink-100">{status.counts[key]}</dd>
                </div>
              ))}
            </dl>
            <Button tone="stop" icon={Trash2} className="min-h-11" disabled={disabled} onClick={() => void remove()}>Remove mailbox</Button>
          </div>
        ) : (
          <p className="text-[15px] text-ink-300">Not set up yet.</p>
        )
      )}
      <ErrorLine message={route.problem} />
    </section>
  );
}

function GoogleSection({ live }: { live: boolean }) {
  const route = useRoute<GoogleStatus>(GOOGLE, true);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const status = route.state;

  const saveClient = async (event: FormEvent) => {
    event.preventDefault();
    const secret = clientSecret;
    setClientSecret('');
    setBusy(true);
    route.setProblem(null);
    setNote(null);
    const reply = await call(GOOGLE, { do: 'client', clientId: clientId.trim(), clientSecret: secret.trim() });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    setNote('Saved. Now connect.');
    await route.load();
  };

  const connect = async () => {
    setBusy(true);
    route.setProblem(null);
    setNote(null);
    const reply = await call<{ url: string }>(GOOGLE, { do: 'connect' });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    // The address holds no secret: it is Google's sign-in page.
    window.open(reply.data.url, '_blank', 'noopener');
    setNote('Sign-in opened in a new tab. Finish it there, then come back and check.');
  };

  const disconnect = async () => {
    setBusy(true);
    route.setProblem(null);
    const reply = await call<{ revoked: boolean }>(GOOGLE, { do: 'disconnect' });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    setNote(reply.data.revoked ? 'Disconnected.' : 'Disconnected here. Google did not confirm. Remove Codoptic from your Google account permissions too.');
    await route.load();
  };

  const disabled = !live || busy;
  return (
    <section className="space-y-3" aria-labelledby="google-heading">
      <Heading id="google-heading">Google</Heading>
      <ol className="list-decimal space-y-1 pl-5 text-[15px] leading-6 text-ink-200 marker:text-ink-400">
        <li>Open console.cloud.google.com and choose or create a project.</li>
        <li>Turn on the Gmail API, Google Calendar API and Google Drive API (APIs &amp; Services, then Library).</li>
        <li>Set up the OAuth consent screen. Keep it on Testing, and add your own address as a test user.</li>
        <li>Create credentials, OAuth client ID, type Desktop app. Copy the client ID and client secret below.</li>
      </ol>
      <p className="text-[13px] leading-5 text-ink-400">A Testing app signs out every 7 days. Connect again when that happens.</p>
      <form onSubmit={(event) => void saveClient(event)} className="space-y-3">
        <Field label="Client ID">
          <input autoComplete="off" spellCheck={false} value={clientId} onChange={(event) => setClientId(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Field label="Client secret">
          <input type="password" autoComplete="off" spellCheck={false} value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={disabled || !clientId.trim() || !clientSecret.trim()}>Save client</Button>
      </form>
      {status && (
        <div className="space-y-2">
          <p role="status" className="text-[15px] leading-6 text-ink-200">
            {status.connected
              ? `Connected${status.email ? ` as ${status.email}` : ''}.`
              : status.configured ? 'Not connected yet.' : 'Not set up yet.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button icon={ExternalLink} tone="go" className="min-h-11" disabled={disabled || !status.configured} onClick={() => void connect()}>
              {status.connected ? 'Connect again' : 'Connect Google'}
            </Button>
            <Button className="min-h-11" disabled={disabled} onClick={() => void route.load()}>Check again</Button>
            {status.connected && <Button tone="stop" icon={Trash2} className="min-h-11" disabled={disabled} onClick={() => void disconnect()}>Disconnect Google</Button>}
          </div>
        </div>
      )}
      {note && <p role="status" className="text-[13px] leading-5 text-ink-300">{note}</p>}
      <ErrorLine message={route.problem} />
    </section>
  );
}

function ModelSection({ tic, settings, live, act }: { tic: TicProfile; settings: TicSettings; live: boolean; act: Act }) {
  const [endpoint, setEndpoint] = useState(settings.localEndpoint ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Shows what is saved; the box keeps what was typed until it is saved.
  useEffect(() => { setEndpoint(settings.localEndpoint ?? ''); }, [settings.localEndpoint]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const value = endpoint.trim();
    if (value && !/^https?:\/\//i.test(value)) return setProblem('Start the address with http:// or https://, or leave it empty.');
    setBusy(true);
    setProblem(null);
    setSaved(false);
    const reply = await act({ do: 'settings', tic: tic.id, change: { localEndpoint: value } });
    setBusy(false);
    if (reply.ok) setSaved(true);
    else setProblem(reply.error);
  };

  return (
    <section className="space-y-3" aria-labelledby="model-heading">
      <Heading id="model-heading">The model on this Mac</Heading>
      <p className="text-[13px] leading-5 text-ink-400">Tic reads private things with a model on this Mac. Leave the address empty and Tic finds the model installed here, or starts it.</p>
      <form onSubmit={(event) => void save(event)} className="space-y-3">
        <Field label="Model address (optional)">
          <input value={endpoint} spellCheck={false} autoComplete="off" placeholder="Leave empty to find one" onChange={(event) => setEndpoint(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={!live || busy}>Save model</Button>
          {saved && <p role="status" className="text-[13px] text-ink-300">Saved.</p>}
        </div>
      </form>
      <ErrorLine message={problem} />
    </section>
  );
}
