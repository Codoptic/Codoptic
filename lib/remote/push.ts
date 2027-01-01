import { generateVAPIDKeys, sendNotification } from 'web-push';
import { composeAlert, type Alert } from '@/lib/alerts/service';
import { brief } from '@/lib/alerts/message';
import { redactSecretText } from '@/lib/security/secrets';
import { cutWords, phoneText } from '@/lib/outbound/markdown';
import { approvalAnswerable } from '@/lib/needsYou/answerable';
import type { ParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { answerActions, type NotificationAction } from './answerActions';
import { home } from './inbox';
import { ALL_ALERTS, PushSubscriptionSchema, readRemote, readRemoteSecrets, updateRemote, updateRemoteSecrets, type Phone, type PhoneAlerts, type PushSubscription } from './store';

/**
 * Lock-screen notifications to paired phones. The text is encrypted for the phone, so the push service of Apple, Google or
 * Mozilla passes it on without being able to read it.
 */

/** The push services of the browsers. A subscription is an address this Mac will call, so it may only be one of theirs. */
const SERVICES = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

export function readSubscription(value: unknown): PushSubscription | null {
  const parsed = PushSubscriptionSchema.safeParse(value);
  if (!parsed.success) return null;
  const url = new URL(parsed.data.endpoint);
  return url.protocol === 'https:' && !url.port && !url.username && SERVICES.some((service) => service.test(url.hostname)) ? parsed.data : null;
}

export async function pushKey(): Promise<string> {
  const known = await readRemoteSecrets();
  if (known.vapidPublic && known.vapidPrivate) return known.vapidPublic;
  const saved = await updateRemoteSecrets((secrets) => {
    if (secrets.vapidPublic && secrets.vapidPrivate) return;
    const made = generateVAPIDKeys();
    Object.assign(secrets, { vapidPublic: made.publicKey, vapidPrivate: made.privateKey });
  });
  return saved.vapidPublic!;
}

export async function setSubscription(phoneId: string, subscription: PushSubscription | null): Promise<void> {
  await updateRemote((remote) => {
    const phone = remote.phones.find((item) => item.id === phoneId);
    if (!phone) return;
    if (subscription) phone.push = subscription;
    else delete phone.push;
  });
}

export async function setAlerts(phoneId: string, alerts: PhoneAlerts): Promise<void> {
  await updateRemote((remote) => {
    const phone = remote.phones.find((item) => item.id === phoneId);
    if (phone) phone.alerts = alerts;
  });
}

/** The kind of news a push is about, or none for a push that is not news (a test, the notice that pushes are on). */
export type AlertKind = keyof PhoneAlerts;

/** Whether a phone wants this kind. A kind with no switch (a message this list does not name) goes to every phone. */
export const wantsAlert = (phone: Pick<Phone, 'alerts'>, kind?: AlertKind): boolean => !kind || (phone.alerts ?? ALL_ALERTS)[kind];

export interface PushNote { title: string; body: string; path: string; tag: string; urgent?: boolean; /** Answer buttons for one approval. Each token is single-use. */ actions?: NotificationAction[] }

/**
 * What the paired phones say about one kind of notice: 'none' when no phone is paired (so a chat channel may take it), 'off' when
 * phones are paired but none asked for this kind (so it goes to the chat note only), and 'on' when at least one wants it.
 */
export async function phoneState(kind?: AlertKind): Promise<'none' | 'off' | 'on'> {
  const remote = await readRemote();
  const paired = remote.enabled ? remote.phones.filter((phone) => phone.push) : [];
  if (!paired.length) return 'none';
  return paired.some((phone) => wantsAlert(phone, kind)) ? 'on' : 'off';
}

/** Sends to every phone that asked for it. A phone whose subscription has ended is taken off the list. */
export async function pushToPhones(note: PushNote, kind?: AlertKind): Promise<number> {
  const remote = await readRemote();
  const phones = remote.enabled ? remote.phones.filter((phone) => phone.push && wantsAlert(phone, kind)) : [];
  if (!phones.length) return 0;
  await pushKey();
  const { vapidPublic, vapidPrivate, url } = await readRemoteSecrets();
  if (!vapidPublic || !vapidPrivate || !url) return 0;
  const { urgent, actions, ...shown } = note;
  // Redacted in full before it is shortened, so a secret cut in half cannot slip through.
  // The buttons travel inside the encrypted payload, with their tokens. The title and body are the only text a phone shows.
  const buttons = actions?.length ? { actions: actions.map(({ action, title, token }) => ({ action, title, token })) } : {};
  const payload = JSON.stringify({ ...shown, title: redactSecretText(note.title).slice(0, 120), body: cutWords(redactSecretText(note.body), 600), ...buttons });
  const sent = await Promise.all(phones.map(async (phone) => {
    try {
      await sendNotification(phone.push!, payload, { vapidDetails: { subject: url, publicKey: vapidPublic, privateKey: vapidPrivate }, TTL: 24 * 60 * 60, urgency: urgent ? 'high' : 'normal', timeout: 15_000 });
      return true;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await setSubscription(phone.id, null);
      else console.error('[phone] a notification was not sent', status ?? (error instanceof Error ? error.message : error));
      return false;
    }
  }));
  return sent.filter(Boolean).length;
}

/** Where a paired phone opens this run. Undefined when no phone could. */
export async function phoneAddress(runId: string): Promise<string | undefined> {
  const [remote, { url }] = await Promise.all([readRemote(), readRemoteSecrets()]);
  return remote.enabled && remote.phones.length && url ? new URL(runPath(runId), url).href : undefined;
}
const runPath = (runId: string) => `/phone?run=${encodeURIComponent(runId)}`;

/** The switch on a phone that governs each alert event. Other events are pushed as they always were. */
const KIND_OF: Partial<Record<Alert['event'], AlertKind>> = { needsYou: 'needs', finished: 'done', stuck: 'stuck' };

export async function pushAlert(alert: Alert): Promise<void> {
  const { message } = await composeAlert(alert);
  // The detail is a command and stays as written; the run's words are Markdown and are read as plain words.
  const what = message.detail ? brief(message.detail, 160) : message.body ? brief(phoneText(message.body), 220) : '';
  await pushToPhones({
    title: message.headline,
    body: [`${message.project}: ${brief(phoneText(message.task), 80)}`, what].filter(Boolean).join('\n'),
    path: alert.run.runId ? runPath(alert.run.runId) : '/phone',
    // A later message about the same run takes the place of the earlier one.
    tag: `run:${alert.run.runId}`,
    urgent: message.urgent,
    actions: alert.event === 'needsYou' && alert.call ? await answerButtons(alert.call) : [],
  }, KIND_OF[alert.event]);
}

/** Approve and Decline for a waiting approval, only where the Needs list would answer it in place. Empty otherwise. */
export async function answerButtons(call: ParkedToolCall): Promise<NotificationAction[]> {
  const view = await home().catch(() => null);
  const need = view?.needs.find((item) => item.toolCallId === call.toolCallId);
  return need ? answerActions({ toolCallId: call.toolCallId, runId: call.runId }, approvalAnswerable(need)) : [];
}
