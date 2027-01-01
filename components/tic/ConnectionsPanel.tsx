'use client';

import { ExternalLink, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, ErrorLine, IconButton, Switch } from '@/components/ui';
import { Field, field } from '@/components/ui/Field';
import type { EmailCounts, EmailStatus } from '@/lib/tic/channels/email';
import type { TelegramStatus } from '@/lib/tic/channels/telegram';
import type { SlackStatus } from '@/lib/tic/channels/slack';
import type { WhatsAppStatus } from '@/lib/tic/channels/whatsapp';
import { SLACK_MANIFEST } from '@/lib/tic/channels/slackManifest';
import type { TicProfile, TicSettings } from '@/lib/tic/types';
import { Heading, type Act } from './shared';

const TELEGRAM = '/api/tic/telegram';
const SLACK = '/api/tic/slack';
const WHATSAPP = '/api/tic/whatsapp';
const EMAIL = '/api/tic/email';
const GOOGLE = '/api/tic/google';

export interface ConnectionsPanelProps {
  tic: TicProfile;
  settings: TicSettings;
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

const WHATSAPP_STATE: Record<WhatsAppStatus['state'], string> = {
  off: 'Not linked yet.',
  linking: 'Waiting for the code to be scanned.',
  running: 'Connected.',
  offline: "Can't reach WhatsApp just now. Tic will keep trying.",
  relink: 'Not linked. Link again to use Tic here.',
  refused: 'WhatsApp refused this device. Link again later.',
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

/** The Google status the Mac route answers: the sign-in, and which apps Tic may use. */
interface GoogleStatus {
  configured: boolean;
  connected: boolean;
  email?: string;
  mayEnd?: boolean;
  apps?: Record<GoogleAppKey, boolean>;
}

type GoogleAppKey = 'gmail' | 'calendar' | 'drive' | 'docs' | 'sheets' | 'slides' | 'files';
/** Short labels for the switches. Gmail, Calendar and Drive start on; the others are off until switched on. */
const GOOGLE_APP_LABELS: Array<[GoogleAppKey, string]> = [
  ['gmail', 'Gmail'],
  ['calendar', 'Calendar'],
  ['drive', 'Drive'],
  ['docs', 'Docs'],
  ['sheets', 'Sheets'],
  ['slides', 'Slides'],
  ['files', 'Make and edit files'],
];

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

export function ConnectionsPanel({ tic, settings, mac, live, act }: ConnectionsPanelProps) {
  const [appleBusy, setAppleBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const turnOn = async (change: { apple: { on: boolean } } | { mac: { on: boolean } }) => {
    setAppleBusy(true);
    setNotice(null);
    const reply = await act({ do: 'settings', tic: tic.id, change });
    setAppleBusy(false);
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

      {mac ? (
        <>
          <TelegramSection live={live} />
          <SlackSection live={live} />
          <WhatsAppSection live={live} />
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

const SLACK_STATE: Record<SlackStatus['state'], string> = {
  off: 'Off',
  running: 'Running',
  bad_token: 'Slack did not accept the app-level token. Paste it again.',
  offline: "Can't reach Slack just now. Tic keeps trying.",
  stopped: 'Stopped',
};

/** WhatsApp as a linked device of the person's own number. The warning and the one tick box come before any link. */
function WhatsAppSection({ live }: { live: boolean }) {
  const route = useRoute<WhatsAppStatus>(WHATSAPP, true);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = route.state;
  const linking = status?.state === 'linking';
  const waiting = linking || status?.state === 'offline';
  // While the code is shown, or Tic is reconnecting, the state is read again every two seconds.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void route.load(), 2000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  const link = async () => {
    setBusy(true);
    route.setProblem(null);
    const reply = await call<WhatsAppStatus>(WHATSAPP, { do: 'link', accepted: true });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    setAccepted(false);
    await route.load();
  };

  const unlink = async () => {
    setBusy(true);
    const reply = await call(WHATSAPP, { do: 'unlink' });
    setBusy(false);
    setAccepted(false);
    if (!reply.ok) return route.setProblem(reply.error);
    await route.load();
  };

  const disabled = !live || busy;
  const connected = status?.linked === true && (status.state === 'running' || status.state === 'offline' || status.state === 'stopped');
  return (
    <section className="space-y-3" aria-labelledby="whatsapp-heading">
      <Heading id="whatsapp-heading">WhatsApp</Heading>
      <p className="text-[15px] leading-6 text-ink-200">
        Tic links to your own WhatsApp number as a linked device. It reads and answers only your “Message yourself” chat. Every other chat, group and status is ignored.
      </p>
      <p role="note" className="text-[15px] leading-6 text-warn">
        WhatsApp does not allow unofficial apps. It can restrict or permanently ban your number for using one, and a ban cannot be undone.
      </p>
      {!status ? (
        <p className="text-[15px] text-ink-300">{route.problem ? '' : 'Checking WhatsApp.'}</p>
      ) : (
        <div className="space-y-1 text-[15px] leading-6 text-ink-200">
          <p role="status">Status: {WHATSAPP_STATE[status.state]}</p>
          {status.lastError && <p className="text-warn">{status.lastError}</p>}
        </div>
      )}
      {linking && status?.qr && (
        <div className="space-y-2 rounded-2xl border border-ink-600 p-4">
          {/* A QR code image, shown only while this Mac is waiting to be linked. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={status.qr} alt="QR code to scan with WhatsApp" width={240} height={240} className="rounded-lg bg-white p-2" />
          <p className="text-[15px] leading-6 text-ink-200">On your phone, open WhatsApp, go to Settings, Linked devices, then Link a device, and scan this code.</p>
        </div>
      )}
      {!connected && !linking && (
        <div className="space-y-3">
          <label className="flex min-h-11 items-start gap-3 text-[15px] leading-6 text-ink-200">
            <input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} disabled={disabled} className="mt-1 size-5 accent-accent" />
            <span>I understand WhatsApp can restrict or permanently ban my number for using an unofficial app, and that I link at my own risk.</span>
          </label>
          <Button tone="go" filled className="min-h-11" busy={busy} disabled={disabled || !accepted} onClick={() => void link()}>
            {status?.state === 'relink' || status?.state === 'refused' ? 'Link again' : 'Link WhatsApp'}
          </Button>
        </div>
      )}
      {status && status.state !== 'off' && (
        <Button tone="stop" icon={Trash2} className="min-h-11" disabled={disabled} onClick={() => void unlink()}>Unlink WhatsApp</Button>
      )}
      <ErrorLine message={route.problem} />
    </section>
  );
}

function SlackSection({ live }: { live: boolean }) {
  const route = useRoute<SlackStatus>(SLACK, true);
  const [bot, setBot] = useState('');
  const [app, setApp] = useState('');
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const status = route.state;

  const copyManifest = async () => {
    try {
      await navigator.clipboard.writeText(SLACK_MANIFEST);
      setCopied(true);
    } catch {
      setCopied(false);
      route.setProblem('The browser would not copy it. Select the text above and copy it by hand.');
    }
  };

  const saveTokens = async (event: FormEvent) => {
    event.preventDefault();
    const bottoken = bot.trim();
    const apptoken = app.trim();
    // Cleared as soon as they are sent, so they do not sit in the boxes.
    setBot('');
    setApp('');
    if (!bottoken || !apptoken) return;
    setBusy(true);
    route.setProblem(null);
    setDone(null);
    const reply = await call<{ botName?: string; workspace?: string }>(SLACK, { do: 'tokens', bot: bottoken, app: apptoken });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    setDone(reply.data.botName ? `Saved and checked. The bot is @${reply.data.botName}.` : 'Saved and checked.');
    await route.load();
  };

  const test = async () => {
    setBusy(true);
    route.setProblem(null);
    setDone(null);
    const reply = await call<{ botName?: string }>(SLACK, { do: 'test' });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    setDone(reply.data.botName ? `Slack answered. The bot is @${reply.data.botName}.` : 'Slack answered.');
    await route.load();
  };

  const pair = async () => {
    setBusy(true);
    route.setProblem(null);
    const reply = await call<{ code: string; expiresAt: number }>(SLACK, { do: 'pair' });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    setPairing({ code: reply.data.code, expiresAt: reply.data.expiresAt });
    await route.load();
  };

  const remove = async () => {
    setBusy(true);
    const reply = await call(SLACK, { do: 'remove' });
    setBusy(false);
    setPairing(null);
    setDone(null);
    if (!reply.ok) return route.setProblem(reply.error);
    await route.load();
  };

  const disabled = !live || busy;
  const ready = !!status?.configured?.bot && !!status.configured.app;
  return (
    <section className="space-y-3" aria-labelledby="slack-heading">
      <Heading id="slack-heading">Slack</Heading>
      {!status ? (
        <p className="text-[15px] text-ink-300">{route.problem ? '' : 'Checking Slack.'}</p>
      ) : (
        <div className="space-y-1 text-[15px] leading-6 text-ink-200">
          {status.botName && <p>Bot: @{status.botName}{status.workspace ? ` in ${status.workspace}` : ''}</p>}
          {ready && <p role="status">Status: {SLACK_STATE[status.state]}</p>}
          {ready && <p>{status.paired ? 'Your Slack account is paired.' : 'Not paired yet. Get a pairing code below.'}</p>}
          {status.paired && status.ignored > 0 && <p className="text-[13px] text-ink-300">{status.ignored} message{status.ignored === 1 ? '' : 's'} from others got no answer.</p>}
          {status.lastError && <p className="text-warn">{status.lastError}</p>}
        </div>
      )}
      <ol className="list-decimal space-y-2 pl-5 text-[15px] leading-6 text-ink-200 marker:text-ink-400">
        <li>
          On api.slack.com, choose Create New App, From a manifest, and pick your workspace. Paste this manifest.
          <pre className="mt-2 max-h-40 overflow-auto rounded-xl border border-ink-600 p-3 text-[13px] leading-5 text-ink-200">{SLACK_MANIFEST}</pre>
          <Button className="mt-2 min-h-11" onClick={() => void copyManifest()}>{copied ? 'Copied' : 'Copy manifest'}</Button>
        </li>
        <li>Install the app to your workspace. Copy the Bot User OAuth Token (starts xoxb-) from OAuth &amp; Permissions and paste it below.</li>
        <li>Under Basic Information, create an app-level token with the connections:write scope. Copy it (starts xapp-) and paste it below.</li>
        <li>Press Save tokens, then Test.</li>
        <li>Get a pairing code. In Slack, open a direct message with Tic and send the code. Only you are obeyed. In a channel, invite Tic with /invite and mention it.</li>
      </ol>
      <form onSubmit={(event) => void saveTokens(event)} className="grid gap-2 sm:grid-cols-2">
        <Field label="Bot token (xoxb-)" className="min-w-0">
          <input type="password" autoComplete="off" spellCheck={false} value={bot} onChange={(event) => setBot(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Field label="App-level token (xapp-)" className="min-w-0">
          <input type="password" autoComplete="off" spellCheck={false} value={app} onChange={(event) => setApp(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Button type="submit" tone="go" filled className="min-h-11 sm:col-span-2" busy={busy} disabled={disabled || !bot.trim() || !app.trim()}>Save tokens</Button>
      </form>
      {done && <p role="status" className="text-[13px] text-ink-300">{done}</p>}
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" disabled={disabled || !ready} onClick={() => void test()}>Test</Button>
        <Button className="min-h-11" disabled={disabled || !ready} onClick={() => void pair()}>
          {status?.paired ? 'Get a new pairing code' : 'Get a pairing code'}
        </Button>
        <Button tone="stop" icon={Trash2} className="min-h-11" disabled={disabled || !status?.configured?.bot} onClick={() => void remove()}>Remove Slack</Button>
      </div>
      {pairing && (
        <div className="space-y-2 rounded-2xl border border-ink-600 p-4">
          <p className="text-[13px] text-ink-300">Valid until {clock(pairing.expiresAt)}.</p>
          <p className="select-all font-mono text-[28px] font-semibold leading-9 tracking-[0.15em] text-ink-100">{pairing.code}</p>
          <p className="text-[15px] leading-6 text-ink-200">Send this code to Tic in a Slack direct message.</p>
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
  const [owners, setOwners] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const status = route.state;

  // Fills the addresses from what is saved, but never over something typed.
  useEffect(() => {
    if (status?.address) setAddress((now) => now || status.address || '');
    if (status?.ownerAddresses) setOwners((now) => (now.length ? now : status.ownerAddresses!));
  }, [status]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const secret = password;
    setPassword('');
    setBusy(true);
    route.setProblem(null);
    const reply = await call<{ status: EmailStatus }>(EMAIL, { do: 'setup', address: address.trim(), password: secret, ownerAddresses: owners });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    await route.load();
  };

  // Once the mailbox is set up, each change to the list is saved as it is made, without the password.
  const changeOwners = async (next: string[]) => {
    const before = owners;
    setOwners(next);
    if (!status?.configured) return;
    setBusy(true);
    route.setProblem(null);
    const reply = await call<{ status: EmailStatus }>(EMAIL, { do: 'owners', ownerAddresses: next });
    setBusy(false);
    if (reply.ok) return void (await route.load());
    setOwners(before);
    route.setProblem(reply.error);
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
        <OwnerAddresses list={owners} onChange={changeOwners} disabled={disabled} />
        <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={disabled || !address.trim() || !password || !owners.length}>Save and start</Button>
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

/** The addresses whose mail counts as the person's. Each is added or removed on its own; at least one is kept. */
function OwnerAddresses({ list, onChange, disabled }: { list: string[]; onChange: (next: string[]) => void; disabled: boolean }) {
  const [typed, setTyped] = useState('');
  const next = typed.trim().toLowerCase();
  const usable = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next) && !list.includes(next) && list.length < 10;
  const add = () => {
    if (!usable) return;
    onChange([...list, next]);
    setTyped('');
  };
  return (
    <div className="space-y-2">
      <Field label="Your own email addresses">
        <div className="flex items-center gap-2">
          <input
            type="email"
            autoComplete="off"
            value={typed}
            disabled={disabled}
            onChange={(event) => setTyped(event.target.value)}
            // Enter adds the address; it must not send the whole form.
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }}
            className={`${field} min-h-11 min-w-0 flex-1`}
          />
          <IconButton icon={Plus} label="Add address" tip="Add address" tone="go" className="!h-11 !w-11 shrink-0" disabled={disabled || !usable} onClick={add} />
        </div>
      </Field>
      {list.length > 0 && (
        <ul aria-label="Your own addresses" className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
          {list.map((one, index) => (
            <li key={one} className="flex items-center gap-2 py-1 pl-4 pr-1">
              <span className="min-w-0 flex-1 break-all py-2 text-[15px] leading-6 text-ink-100">{one}</span>
              {index === 0 && list.length > 1 && <span className="shrink-0 text-[13px] text-ink-400">Tic writes here</span>}
              <IconButton icon={Trash2} label={`Remove ${one}`} tip="Remove address" tone="stop" className="!h-11 !w-11 shrink-0" disabled={disabled || list.length === 1} onClick={() => onChange(list.filter((item) => item !== one))} />
            </li>
          ))}
        </ul>
      )}
      <p className="text-[13px] leading-5 text-ink-400">Tic obeys mail from these addresses only. Mail from anyone else is never answered.</p>
    </div>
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

  // Set while a sign-in is waiting: the link is there if the tab was blocked, and coming back to this window reads the result.
  const [signIn, setSignIn] = useState<string | null>(null);
  const reload = route.load;
  useEffect(() => {
    if (!signIn) return;
    const look = () => void reload();
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, [signIn, reload]);

  const connect = async () => {
    setBusy(true);
    route.setProblem(null);
    setNote(null);
    const reply = await call<{ url: string }>(GOOGLE, { do: 'connect' });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    // The address holds no secret: it is Google's sign-in page.
    window.open(reply.data.url, '_blank', 'noopener');
    setSignIn(reply.data.url);
    setNote('Finish signing in on the Google tab. This updates when you come back.');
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

  // One switch per app. Each change is saved on the Mac; the next connect asks Google only for the apps that are new.
  const setApp = async (app: GoogleAppKey, on: boolean) => {
    const next = { ...(status?.apps ?? {}), [app]: on } as Record<GoogleAppKey, boolean>;
    setBusy(true);
    route.setProblem(null);
    const reply = await call(GOOGLE, { do: 'apps', apps: next });
    setBusy(false);
    if (!reply.ok) return route.setProblem(reply.error);
    await route.load();
  };

  const disabled = !live || busy;
  return (
    <section className="space-y-3" aria-labelledby="google-heading">
      <Heading id="google-heading">Google</Heading>
      <ol className="list-decimal space-y-1 pl-5 text-[15px] leading-6 text-ink-200 marker:text-ink-400">
        <li>Open console.cloud.google.com and choose or create a project.</li>
        <li>Turn on the Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets and Google Slides APIs (APIs &amp; Services, then Library). Turn on only the apps you switch on below.</li>
        <li>Set up the OAuth consent screen. Internal is for a Google Workspace account: no weekly sign-in. Testing is for a personal account: add your own address as a test user, and Google ends the sign-in every 7 days.</li>
        <li>Create credentials, OAuth client ID, type Desktop app. Copy the client ID and client secret below.</li>
      </ol>
      <form onSubmit={(event) => void saveClient(event)} className="space-y-3">
        <Field label="Client ID">
          <input autoComplete="off" spellCheck={false} value={clientId} onChange={(event) => setClientId(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Field label="Client secret">
          <input type="password" autoComplete="off" spellCheck={false} value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} className={`${field} min-h-11`} />
        </Field>
        <Button type="submit" tone="go" filled className="min-h-11" busy={busy} disabled={disabled || !clientId.trim() || !clientSecret.trim()}>Save client</Button>
      </form>
      {status?.connected && status.mayEnd && <p role="status" className="text-[13px] leading-5 text-ink-300">This sign-in is seven days old. On a Testing app, Google may end it: connect again if Tic says it cannot reach Google.</p>}
      {status?.connected && status.apps && (
        <fieldset className="space-y-1" disabled={disabled}>
          <legend className="text-[15px] font-semibold text-ink-100">Apps Tic may use</legend>
          <p className="text-[13px] leading-5 text-ink-400">Tic keeps what it reads on this Mac’s model.</p>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {GOOGLE_APP_LABELS.map(([app, label]) => (
              <label key={app} className="inline-flex min-h-11 items-center gap-2 text-[15px] text-ink-200">
                <input type="checkbox" className="h-5 w-5" checked={status.apps?.[app] === true} onChange={(event) => void setApp(app, event.target.checked)} />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      )}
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
            <IconButton icon={RefreshCw} className="!h-11 !w-11" disabled={disabled} label="Check again" tip="Ask Google again" onClick={() => void route.load()} />
            {status.connected && <Button tone="stop" icon={Trash2} className="min-h-11" disabled={disabled} onClick={() => void disconnect()}>Disconnect Google</Button>}
          </div>
        </div>
      )}
      {signIn && route.state?.connected ? null : note && <p role="status" className="text-[13px] leading-5 text-ink-300">{note}</p>}
      {signIn && !route.state?.connected && (
        <a href={signIn} target="_blank" rel="noopener noreferrer" className="ui-target inline-flex min-h-11 items-center text-[15px] font-semibold text-accent underline underline-offset-2">
          Open the Google sign-in page
        </a>
      )}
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
