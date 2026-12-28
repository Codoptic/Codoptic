import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { processShared } from '@/lib/processShared';

/**
 * How a person wants to hear from their runs. The choices and the secrets are two files in the user's Codoptic folder;
 * secrets.json is a name the agent's own file and shell rules already treat as a secret. Nothing here is in a repository.
 */

const EventsSchema = z.object({
  /** An approval, a question, or changes waiting for review. */
  needsYou: z.boolean().default(true),
  /** A run finished or failed. */
  finished: z.boolean().default(true),
  /** The model provider has not answered for five minutes. */
  stuck: z.boolean().default(true),
  /** A scheduled run has failed several times in a row. Sent once for each run of failures, not on every failure. */
  scheduleFailing: z.boolean().default(true),
  /** A token budget is at 80% or used up. Sent once for each limit and span. */
  budgetUsed: z.boolean().default(true),
  /** A run has been working for half an hour. Sent once, so it can be stopped or steered from elsewhere. */
  stillGoing: z.boolean().default(true),
});

/** Where a message is a nuisance unless it asks for something. */
const QuietEventsSchema = EventsSchema.extend({ stillGoing: z.boolean().default(false) });

const port = z.number().int().min(1).max(65_535);
const host = z.string().trim().max(253).regex(/^[A-Za-z0-9.-]*$/, 'Enter a server name such as smtp.example.com.');
const oneLine = (max: number) => z.string().trim().max(max).regex(/^[^\r\n]*$/);

/**
 * A topic is a password: anyone who can guess it reads the codes that approve a request sent to it. So a short one is refused.
 * An empty topic is allowed (ntfy is off).
 */
export const MIN_TOPIC_LENGTH = 24;
const isLongEnough = (topic: string) => topic.length === 0 || topic.length >= MIN_TOPIC_LENGTH;
const topicTooShort = `Use at least ${MIN_TOPIC_LENGTH} letters or digits. A short topic can be guessed, and then anyone can read your approval codes.`;

export const MAX_ALERT_ADDRESSES = 10;

/** The addresses in the "send to" box: separated by commas, semicolons or spaces, each listed once. */
export function alertAddresses(to: string): string[] {
  const seen = new Map<string, string>();
  for (const address of to.split(/[,;\s]+/)) if (address && !seen.has(address.toLowerCase())) seen.set(address.toLowerCase(), address);
  return [...seen.values()];
}

const isAddressList = (value: string) => {
  const list = alertAddresses(value);
  return list.length <= MAX_ALERT_ADDRESSES && list.every((address) => z.email().max(254).safeParse(address).success);
};

/** Kept as one line of text, so a file saved with a single address still reads. */
const AddressListSchema = z
  .string()
  .max(3_000)
  .refine(isAddressList, `Enter email addresses separated by commas, up to ${MAX_ALERT_ADDRESSES}.`)
  .transform((value) => alertAddresses(value).join(', '));

export const AlertSettingsSchema = z.object({
  /** Email and ntfy wait this long, so an answer given at the desk sends nothing. */
  delaySeconds: z.number().int().min(0).max(3_600).default(60),
  /** A finished run shorter than this sends no alert. */
  minRunMinutes: z.number().min(0).max(1_440).default(2),
  // At the desk a run that is still going can be seen, so the Mac says it only when asked to.
  mac: z.object({ enabled: z.boolean().default(true), events: QuietEventsSchema.prefault({}) }).prefault({}),
  email: z
    .object({
      enabled: z.boolean().default(false),
      /** One address, or several separated by commas. Every alert goes to all of them, and any of them may answer. */
      to: AddressListSchema.default(''),
      /** Read answers sent back to the mailbox. */
      replies: z.boolean().default(true),
      events: QuietEventsSchema.prefault({}),
      /** Empty host: use the mailbox in .env.local. */
      server: z.object({ host: host.default(''), port: port.default(465), user: oneLine(254).default(''), imapHost: host.default(''), imapPort: port.default(993) }).prefault({}),
    })
    .prefault({}),
  ntfy: z
    .object({
      enabled: z.boolean().default(false),
      server: z.url().max(300).refine(isSafeNtfyServer, 'Use an https address.').default('https://ntfy.sh'),
      topic: z.string().trim().max(64).regex(/^[A-Za-z0-9_-]*$/, 'Use letters, digits, - and _ only.').refine(isLongEnough, topicTooShort).default(''),
      /** Answer from the phone, with buttons or words. */
      replies: z.boolean().default(true),
      events: EventsSchema.prefault({}),
    })
    .prefault({}),
});
export type AlertSettings = z.infer<typeof AlertSettingsSchema>;
export type AlertEvent = keyof AlertSettings['mac']['events'];

/** Plain http is allowed only to this computer. */
function isSafeNtfyServer(value: string): boolean {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
}

/**
 * The ntfy topics are kept with the secrets: anyone who reads one sees the codes that approve a request, and the agent can
 * read every other file here.
 */
const TopicSchema = z.string().max(64).regex(/^[A-Za-z0-9_-]*$/);
const SecretsSchema = z.object({ smtpPassword: z.string().max(500).optional(), ntfyToken: z.string().max(500).optional(), ntfyTopic: TopicSchema.optional(), ntfyReplyTopic: TopicSchema.optional() });
export type AlertSecrets = z.infer<typeof SecretsSchema>;

export function alertsFolder(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'alerts');
}

/** Settings and secrets are small. A file far larger than that is not read, so a bloated one cannot exhaust memory (F-15). */
const MAX_JSON_BYTES = 256 * 1024;

async function readJson(name: string): Promise<unknown> {
  try {
    const file = path.join(alertsFolder(), name);
    if ((await fs.stat(file)).size > MAX_JSON_BYTES) return {};
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return {};
  }
}

export async function readAlertSettings(): Promise<AlertSettings> {
  const parsed = AlertSettingsSchema.safeParse(await readJson('settings.json'));
  const settings = parsed.success ? parsed.data : AlertSettingsSchema.parse({});
  const { ntfyTopic } = await readAlertSecrets();
  // A file saved before the topic moved still holds it. A short one saved before the rule is not used.
  if (ntfyTopic === undefined) return settings;
  return { ...settings, ntfy: { ...settings.ntfy, topic: isLongEnough(ntfyTopic) ? ntfyTopic : '' } };
}

/** 128 random bits: a topic's name is its only lock. */
const newReplyTopic = () => `codoptic-reply-${randomBytes(16).toString('hex')}`;

export async function readAlertSecrets(): Promise<AlertSecrets> {
  const parsed = SecretsSchema.safeParse(await readJson('secrets.json'));
  return parsed.success ? parsed.data : {};
}

/** Saves the choices. A secret left undefined keeps its value; an empty one is removed. Saves run one after another, so two never lose each other's secret. */
const saves = processShared('alerts.saves', () => ({ last: Promise.resolve() }));
export function saveAlertSettings(next: AlertSettings, secrets: AlertSecrets = {}): Promise<void> {
  const run = saves.last.then(() => writeAlertSettings(next, secrets));
  saves.last = run.catch(() => undefined);
  return run;
}

async function writeAlertSettings(next: AlertSettings, secrets: AlertSecrets): Promise<void> {
  const [before, stored] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const merged: AlertSecrets = { ...stored };
  // A stored secret belongs to the server it was typed for. It is never sent to a new one.
  const mail = (settings: AlertSettings) => JSON.stringify([settings.email.server.host, settings.email.server.user, settings.email.server.imapHost]);
  if (mail(before) !== mail(next)) delete merged.smtpPassword;
  if (before.ntfy.server !== next.ntfy.server) delete merged.ntfyToken;
  for (const key of ['smtpPassword', 'ntfyToken'] as const) {
    if (secrets[key] === undefined) continue;
    if (secrets[key]) merged[key] = secrets[key];
    else delete merged[key];
  }
  // A new topic gets a new place to answer, so an old one stops working.
  if (!merged.ntfyReplyTopic || before.ntfy.topic !== next.ntfy.topic) merged.ntfyReplyTopic = newReplyTopic();
  merged.ntfyTopic = next.ntfy.topic;
  next = { ...next, ntfy: { ...next.ntfy, topic: '' } };
  await fs.mkdir(alertsFolder(), { recursive: true, mode: 0o700 });
  await writeFileAtomic(path.join(alertsFolder(), 'secrets.json'), JSON.stringify(merged), 0o600);
  await writeFileAtomic(path.join(alertsFolder(), 'settings.json'), `${JSON.stringify(next, null, 2)}\n`, 0o600);
}

export interface MailAccount {
  host: string;
  port: number;
  user: string;
  password: string;
  imapHost: string;
  imapPort: number;
}

const imapFor = (smtpHost: string) => smtpHost.replace(/^smtp\./i, 'imap.');

/**
 * The mailbox alerts are sent from: the one typed in Settings; otherwise Codoptic's own Gmail box (TIC_EMAIL_ADDRESS and
 * its app password), so everything Codoptic sends comes from one address; otherwise the SMTP_* values.
 */
export function mailAccount(settings: AlertSettings, secrets: AlertSecrets, env: Record<string, string | undefined> = process.env): MailAccount | null {
  const own = settings.email.server;
  if (own.host) {
    if (!own.user || !secrets.smtpPassword) return null;
    return { host: own.host, port: own.port, user: own.user, password: secrets.smtpPassword, imapHost: own.imapHost || imapFor(own.host), imapPort: own.imapPort };
  }
  // Google shows an app password in groups of four; the spaces are not part of it.
  const agent = env.TIC_EMAIL_ADDRESS?.trim();
  const agentPassword = env.TIC_EMAIL_APP_PASSWORD?.replace(/\s/g, '');
  if (agent && agentPassword && /@(gmail|googlemail)\.com$/i.test(agent)) {
    return { host: 'smtp.gmail.com', port: 465, user: agent, password: agentPassword, imapHost: 'imap.gmail.com', imapPort: 993 };
  }
  const password = env.SMTP_PASSWORD?.replace(/\s/g, '');
  if (!env.SMTP_HOST || !env.SMTP_USER || !password) return null;
  return { host: env.SMTP_HOST, port: Number(env.SMTP_PORT) || 465, user: env.SMTP_USER, password, imapHost: env.IMAP_HOST || imapFor(env.SMTP_HOST), imapPort: Number(env.IMAP_PORT) || 993 };
}

/** What the page may see: every choice, and only whether each secret is set. */
export async function alertSettingsView() {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const fromEnv = mailAccount({ ...settings, email: { ...settings.email, server: { ...settings.email.server, host: '' } } }, {});
  return {
    settings,
    has: { smtpPassword: Boolean(secrets.smtpPassword), ntfyToken: Boolean(secrets.ntfyToken) },
    serverMailbox: fromEnv ? { host: fromEnv.host, user: fromEnv.user } : null,
    canSendEmail: mailAccount(settings, secrets) !== null,
  };
}
export type AlertSettingsView = Awaited<ReturnType<typeof alertSettingsView>>;
