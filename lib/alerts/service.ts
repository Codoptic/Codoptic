import { answerToolCall } from '@/lib/code-space/runtime/answerToolCall';
import { getParkedToolCall, type ParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { abortRun, getRunAbortSignal } from '@/lib/code-space/runtime/runAbortRegistry';
import { onRunSignal, type RunSignal } from '@/lib/code-space/runtime/runSignals';
import type { RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { enqueueSteer } from '@/lib/code-space/runtime/steerQueue';
import { processShared } from '@/lib/processShared';
import { redactSecretText, redactSecretsDeep } from '@/lib/security/secrets';
import { notifyMac, sendEmail, sendNtfy, type Mail } from './channels';
import { ReplyWatcher, type Reply } from './mailbox';
import { REPLY_MARKER, openReplyCode, peekReplyCode, readAction, takeReplyCode, type ReplyInstruction, type ReplyTarget } from './replies';
import { mailAccount, readAlertSecrets, readAlertSettings, type AlertEvent, type AlertSettings } from './settings';

/** How long the model provider must have been silent before a run counts as stuck. */
export const STUCK_MS = 5 * 60_000;
const DETAIL_CHARS = 3_000;

export interface Alert {
  event: AlertEvent;
  run: RunIndexRecord;
  /** The request waiting for a yes or no. */
  call?: ParkedToolCall;
}

export interface AlertNotice {
  event: AlertEvent;
  title: string;
  text: string;
}

interface Tab {
  notify: boolean;
  send: (notice: AlertNotice) => void;
}

interface State {
  started: boolean;
  tabs: Set<Tab>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  latest: Map<string, RunIndexRecord['state']>;
  watcher: ReplyWatcher | null;
  lastProblem: string | null;
}
const state = processShared<State>('alerts.state', () => ({ started: false, tabs: new Set(), timers: new Map(), latest: new Map(), watcher: null, lastProblem: null }));

/** Open pages listen here (app/api/alerts/stream). Returns the function that stops listening. */
export function addAlertTab(tab: Tab): () => void {
  state.tabs.add(tab);
  return () => void state.tabs.delete(tab);
}

export function alertProblem(): string | null {
  return state.lastProblem ?? state.watcher?.problem ?? null;
}

/** Called once when the server starts. */
export function startAlerts(): void {
  if (state.started) return;
  state.started = true;
  onRunSignal((signal) => void onSignal(signal).catch(report));
}

function report(error: unknown): void {
  state.lastProblem = error instanceof Error ? redactSecretText(error.message).slice(0, 300) : 'An alert could not be sent.';
  console.error('[alerts]', state.lastProblem);
}

/** What this change means to a person, or null when it is not worth an alert. */
export function alertFor(signal: RunSignal, settings: Pick<AlertSettings, 'minRunMinutes'>, call?: ParkedToolCall): Alert | null {
  const { run } = signal;
  if (signal.toolCallId) return call ? { event: 'needsYou', run, call } : null;
  if (run.state === 'waiting') return { event: 'needsYou', run };
  if (run.state === 'blocked') return { event: 'stuck', run };
  if (run.state !== 'done' && run.state !== 'failed') return null;
  // One try out of several is not a result yet, and a quick answer was read on the screen.
  if (run.comparisonId) return null;
  return (run.endedAt ?? run.updatedAt) - run.startedAt >= settings.minRunMinutes * 60_000 ? { event: 'finished', run } : null;
}

async function onSignal(signal: RunSignal): Promise<void> {
  const { run, toolCallId } = signal;
  state.latest.set(run.runId, run.state);
  if (state.latest.size > 500) state.latest.delete(state.latest.keys().next().value as string);
  const settings = await readAlertSettings();
  const alert = alertFor(signal, settings, toolCallId ? getParkedToolCall(toolCallId) : undefined);
  if (!alert) return;
  const { event } = alert;
  const isCurrent = () => (toolCallId ? getParkedToolCall(toolCallId) !== undefined : state.latest.get(run.runId) === run.state);
  const stuckFor = event === 'stuck' ? STUCK_MS : 0;
  later(`mac:${run.runId}:${toolCallId ?? event}`, stuckFor, () => (isCurrent() ? sendToMac(alert, settings) : undefined));
  later(`away:${run.runId}:${toolCallId ?? event}`, stuckFor + settings.delaySeconds * 1000, () => (isCurrent() ? sendAway(alert) : undefined));
}

/** One timer per thing to say: a run that flickers between two states says it once. */
function later(key: string, ms: number, action: () => Promise<void> | undefined): void {
  clearTimeout(state.timers.get(key));
  const timer = setTimeout(() => {
    state.timers.delete(key);
    void Promise.resolve(action()).catch(report);
  }, ms);
  timer.unref?.();
  state.timers.set(key, timer);
}

const HEADLINES: Record<AlertEvent, string> = {
  needsYou: 'Codoptic needs you',
  finished: 'A Codoptic run finished',
  stuck: 'A Codoptic run is stuck',
  scheduleFailing: 'A scheduled Codoptic run keeps failing',
};

function headline({ event, run }: Alert): string {
  return event === 'finished' && run.state === 'failed' ? 'A Codoptic run failed' : HEADLINES[event];
}

async function sendToMac(alert: Alert, settings: AlertSettings): Promise<void> {
  if (!settings.mac.enabled || !settings.mac.events[alert.event]) return;
  const notice: AlertNotice = { event: alert.event, title: headline(alert), text: redactSecretText(`${alert.run.projectName}: ${alert.run.title}`).slice(0, 180) };
  for (const tab of state.tabs) tab.send(notice);
  // An open page that may show notifications does it itself, because a click there opens the run.
  if (![...state.tabs].some((tab) => tab.notify)) await notifyMac(notice.title, notice.text);
}

async function sendAway(alert: Alert): Promise<void> {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const sends: Array<Promise<void>> = [];
  if (settings.ntfy.enabled && settings.ntfy.events[alert.event]) {
    sends.push(sendNtfy(settings, secrets, { title: headline(alert), text: 'Open Codoptic on your Mac to see it.', urgent: alert.event === 'needsYou' }));
  }
  if (settings.email.enabled && settings.email.events[alert.event]) {
    const code = canAnswer(alert) && settings.email.replies ? openReplyCode({ kind: 'run', runId: alert.run.runId, toolCallId: alert.call?.toolCallId }) : undefined;
    sends.push(
      sendEmail(settings, secrets, alertMail(alert, code)).then(
        () => (code ? void watcher().wake() : undefined),
        (error: unknown) => {
          if (code) takeReplyCode(code);
          throw error;
        },
      ),
    );
  }
  const failed = (await Promise.allSettled(sends)).find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
  if (sends.length) state.lastProblem = null;
}

/**
 * Tells the person a schedule has failed several runs in a row. It goes through the same channels and settings as the other
 * alerts (Mac, ntfy, email), and the caller sends it once per run of failures. Nothing here names a model's answer or a key.
 */
export async function alertScheduleFailing(detail: { projectName: string; name: string; streak: number }): Promise<void> {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const title = HEADLINES.scheduleFailing;
  const text = redactSecretText(`${detail.projectName}: ${detail.name} failed ${detail.streak} runs in a row. Open Codoptic to see why.`).slice(0, 180);
  const sends: Array<Promise<void>> = [];
  if (settings.mac.enabled && settings.mac.events.scheduleFailing) {
    for (const tab of state.tabs) tab.send({ event: 'scheduleFailing', title, text });
    if (![...state.tabs].some((tab) => tab.notify)) sends.push(notifyMac(title, text));
  }
  if (settings.ntfy.enabled && settings.ntfy.events.scheduleFailing) {
    sends.push(sendNtfy(settings, secrets, { title, text: 'Open Codoptic on your Mac to see it.', urgent: false }));
  }
  if (settings.email.enabled && settings.email.events.scheduleFailing) {
    sends.push(sendEmail(settings, secrets, { subject: title, text: `${text}

Open Codoptic on your Mac to see the last error and the schedule's next try.` }));
  }
  const failed = (await Promise.allSettled(sends)).find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}

/** A reply can reach a run only while it is live. One that paused on a question has ended, and is answered in Codoptic. */
const canAnswer = ({ run }: Alert): boolean => {
  const live = getRunAbortSignal(run.runId);
  return live !== undefined && !live.aborted;
};

/** The email. It shows what would run, so a yes is never given blind; anything that looks like a secret is removed. */
export function alertMail(alert: Alert, code?: string): Mail {
  const { run, call } = alert;
  const lines = [headline(alert), '', `Project: ${run.projectName}`, `Task: ${run.title}`];
  if (call) {
    const input = JSON.stringify(redactSecretsDeep(call.input), null, 2) ?? '';
    lines.push('', `It wants to use: ${call.name}`, input.length > DETAIL_CHARS ? `${input.slice(0, DETAIL_CHARS)}\n(cut short: ${input.length - DETAIL_CHARS} more characters. Read all of it in Codoptic before you approve.)` : input);
    if (call.expiresAt) lines.push('', `If nobody answers by ${new Date(call.expiresAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })}, it is declined and the run carries on without it.`);
  } else if (run.note) lines.push('', run.note);
  if (code) {
    lines.push(
      '',
      'Answer by replying to this email:',
      ...(call ? ['  APPROVE   let it do this once', '  DECLINE   refuse this'] : []),
      '  STOP      stop the run',
      call ? '  Anything else declines this and is passed to the run as an instruction.' : '  Anything else is passed to the run as an instruction.',
      '',
      'Only the first reply counts, within 24 hours.',
      '',
      `----- ${REPLY_MARKER} -----`,
    );
  } else if (alert.event === 'needsYou') lines.push('', 'Open Codoptic on your Mac to answer.');
  const text = redactSecretText(lines.join('\n'));
  const subject = redactSecretText(`${headline(alert)}: ${run.projectName}`);
  return { subject: code ? `${subject} [Codoptic ${code}]` : subject, text };
}

export function watcher(): ReplyWatcher {
  return (state.watcher ??= new ReplyWatcher({
    account: async () => {
      const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
      const account = mailAccount(settings, secrets);
      return account && settings.email.enabled && settings.email.replies && settings.email.to ? { account, owner: settings.email.to } : null;
    },
    onReply: async (reply) => {
      const answer = await applyReply(reply).catch((error: unknown) => {
        report(error);
        return 'Your reply arrived but could not be applied. Open Codoptic to answer.';
      });
      if (answer) await confirm(answer).catch(report);
    },
  }));
}

/** Tells the person what their reply did. Always to the saved address, never to whoever wrote. */
async function confirm(text: string): Promise<void> {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  await sendEmail(settings, secrets, { subject: `Codoptic: ${text.split('. ')[0]!.replace(/\.$/, '')}`, text });
}

/** Does what a reply asks, once, for the one request its code was made for. Returns what to tell the person. */
export async function applyReply(reply: Reply): Promise<string | null> {
  const target = peekReplyCode(reply.code);
  if (!target) return null;
  if (reply.text === null) return 'A reply was ignored. The mail server could not confirm it came from you, so nothing was changed. Answer in Codoptic instead.';
  const action = readAction(reply.text);
  if (action.type === 'empty') return 'Your reply had no text above the quoted alert, so nothing was changed. Reply to the alert again, or answer in Codoptic.';
  if (action.type === 'unclear') return 'Nothing was changed. Your reply starts with an answer and says more under it, so it is not clear what you want. Reply to the alert again with only APPROVE, DECLINE or STOP, or with only the instruction.';
  takeReplyCode(reply.code);
  if (target.kind === 'test') return 'Your reply was received. Answers by email work.';
  return act(target, action);
}

async function act(target: ReplyTarget, action: ReplyInstruction): Promise<string> {
  const { runId, toolCallId } = target;
  const live = getRunAbortSignal(runId);
  if (!live || live.aborted) return 'The run had already ended, so your reply changed nothing.';
  if (action.type === 'stop') {
    abortRun(runId, 'Stopped by an email reply.');
    return 'The run was stopped.';
  }
  if (action.type === 'approve' || action.type === 'decline') {
    if (!toolCallId) return 'Nothing was changed. That alert had no request to approve or decline.';
    const answered = await answerToolCall(toolCallId, action.type === 'approve' ? { decision: 'approved', scope: 'once' } : { decision: 'rejected', reason: 'Declined by an email reply.' });
    if (answered.status !== 200) return 'The request was no longer waiting, so your reply changed nothing.';
    return action.type === 'approve' ? 'The request was approved, once.' : 'The request was declined.';
  }
  // The instruction goes first, so the run finds it as soon as the refusal lets it go on.
  enqueueSteer(runId, action.text, 'steer');
  const declined = toolCallId ? (await answerToolCall(toolCallId, { decision: 'rejected', reason: 'Declined by an email reply that gave an instruction instead.' })).status === 200 : false;
  return declined ? 'Your instruction was sent to the run. The waiting request was declined.' : 'Your instruction was sent to the run.';
}

/** Sends one message through a channel so the person can see it works. */
export async function sendTestAlert(channel: 'mac' | 'email' | 'ntfy'): Promise<string> {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  if (channel === 'mac') {
    const notice: AlertNotice = { event: 'finished', title: 'Codoptic test', text: 'Alerts on this Mac work.' };
    for (const tab of state.tabs) tab.send(notice);
    if (![...state.tabs].some((tab) => tab.notify)) await notifyMac(notice.title, notice.text);
    return 'Sent. If nothing appeared, allow notifications for your browser, or for Script Editor, in System Settings.';
  }
  if (channel === 'ntfy') {
    await sendNtfy(settings, secrets, { title: 'Codoptic test', text: 'Alerts through ntfy work.', urgent: false });
    return 'Sent. It should reach your phone in a few seconds.';
  }
  const code = settings.email.enabled && settings.email.replies ? openReplyCode({ kind: 'test', runId: '' }) : undefined;
  try {
    await sendEmail(settings, secrets, {
      subject: code ? `Codoptic test [Codoptic ${code}]` : 'Codoptic test',
      text: code ? `Alerts by email work.\n\nReply with any word to check that answers work too.\n\n----- ${REPLY_MARKER} -----` : 'Alerts by email work.',
    });
  } catch (error) {
    if (code) takeReplyCode(code);
    throw error;
  }
  if (code) void watcher().wake();
  return code ? `Sent to ${settings.email.to}. Reply to it to check that answers work.` : `Sent to ${settings.email.to}.`;
}
