import { folderQuestion } from '@/lib/code-space/approvalKinds';
import { givenName } from '@/lib/code-space/runtime/conversationList';
import { createHash, randomBytes } from 'node:crypto';
import { countChanges, unifiedDiff } from '@/lib/code-space/lineDiff';
import { loadPendingValidation } from '@/lib/code-space/runtime/pendingValidation';
import { settleReview } from '@/lib/code-space/runtime/settleReview';
import { answerToolCall } from '@/lib/code-space/runtime/answerToolCall';
import { getParkedToolCall, type ParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { isServerQuestion, serverOf } from '@/lib/code-space/runtime/mcp/serverQuestion';
import { abortRun, getRunAbortSignal } from '@/lib/code-space/runtime/runAbortRegistry';
import { onRunSignal, type RunSignal } from '@/lib/code-space/runtime/runSignals';
import { readRunRecord, type RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { enqueueSteer } from '@/lib/code-space/runtime/steerQueue';
import { processShared } from '@/lib/processShared';
import { requestText } from '@/lib/code-space/requestText';
import { redactSecretText } from '@/lib/security/secrets';
import { phoneText } from '@/lib/outbound/markdown';
import { formatTokens } from '@/lib/analytics/format';
import { answerQuestion, continueSession, nextQuestion, readContinuation } from '@/lib/code-space/runtime/sessionContinuation';
import { questionLabels, readClarificationAnswer } from '@/lib/code-space/clarificationAnswers';
import { noteSent } from './sentLog';
import { notifyMac, sendEmail, sendNtfy } from './channels';
import { brief, mailMessage, ntfyMessage, questionMessage, type AlertMessage } from './message';
import { NtfyReplies, type NtfyReply } from './ntfyReplies';
import { ReplyWatcher, type Reply } from './mailbox';
import { dropReplyCodes, openReplyCode, peekReplyCode, readAction, replyCandidates, restoreReplyCodes, sentBeforeOpened, takeReplyCode, type ReplyInstruction, type ReplyTarget } from './replies';
import { alertAddresses, mailAccount, readAlertSecrets, readAlertSettings, type AlertEvent, type AlertSecrets, type AlertSettings } from './settings';
import { takeFinishWatch } from '@/lib/remote/watchFinish';

/** How long the model provider must have been silent before a run counts as stuck. */
export const STUCK_MS = 5 * 60_000;

export interface Alert {
  event: AlertEvent;
  run: RunIndexRecord;
  /** The request waiting for a yes or no. */
  call?: ParkedToolCall;
  /** Stuck on the work itself, not on a model that does not answer. */
  noProgress?: boolean;
  /** A note the agent or the server wrote for the person, in its own words: shown as it is. */
  note?: string;
  urgent?: boolean;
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
  phone: NtfyReplies | null;
  /** Words sent without saying what they answer, kept until the person picks (askWhich). */
  held: Map<string, { text: string; until: number }>;
  lastProblem: string | null;
}
const state = processShared<State>('alerts.state', () => ({ started: false, tabs: new Set(), timers: new Map(), latest: new Map(), watcher: null, phone: null, held: new Map(), lastProblem: null }));

/** Open pages listen here (app/api/alerts/stream). Returns the function that stops listening. */
export function addAlertTab(tab: Tab): () => void {
  state.tabs.add(tab);
  return () => void state.tabs.delete(tab);
}

export function alertProblem(): string | null {
  return state.lastProblem ?? state.watcher?.problem ?? state.phone?.problem ?? null;
}

/** Called once when the server starts. */
export function startAlerts(): void {
  if (state.started) return;
  state.started = true;
  onRunSignal((signal) => void onSignal(signal).catch(report));
}

/** After a restart: questions asked before it can still be answered from a phone or by email. */
export async function resumeAnswers(): Promise<void> {
  const { count, changedAt } = await restoreReplyCodes();
  if (!count) return;
  phone().readFrom(changedAt);
  listen();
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
  if (!toolCallId && signal.before === 'waiting' && run.state !== 'waiting') await settleAlerts(run.runId);
  if (run.endedAt || ['done', 'failed', 'stopped', 'interrupted'].includes(run.state)) {
    // An ended run can no longer be stopped or steered from an earlier message.
    dropReplyCodes((target) => target.kind === 'run' && target.runId === run.runId);
    clearTimeout(state.timers.get(`long:${run.runId}`));
    state.timers.delete(`long:${run.runId}`);
  }
  const settings = await readAlertSettings();
  // Said once per run, so a long one can be stopped or steered from the phone while nothing is wrong with it.
  if (run.state === 'working' && !run.comparisonId && !state.timers.has(`long:${run.runId}`) && Date.now() - run.startedAt < LONG_RUN_MS)
    later(`long:${run.runId}`, LONG_RUN_MS - (Date.now() - run.startedAt), async () => {
      if (state.latest.get(run.runId) !== 'working') return;
      const alert: Alert = { event: 'stillGoing', run };
      await Promise.all([sendToMac(alert, await readAlertSettings()), sendAway(alert)]);
    });
  const usual = alertFor(signal, settings, toolCallId ? getParkedToolCall(toolCallId) : undefined);
  // The phone asked to hear when this conversation finishes: then it is said however short the run was.
  const asked = !toolCallId && (run.state === 'done' || run.state === 'failed') && !run.comparisonId && takeFinishWatch(run.sessionId);
  const alert = usual ?? (asked ? ({ event: 'finished', run } satisfies Alert) : null);
  if (!alert) return;
  const { event } = alert;
  const isCurrent = () => (toolCallId ? getParkedToolCall(toolCallId) !== undefined : state.latest.get(run.runId) === run.state);
  const stuckFor = event === 'stuck' ? STUCK_MS : 0;
  later(`mac:${run.runId}:${toolCallId ?? event}`, stuckFor, () => (isCurrent() ? sendToMac(alert, settings) : undefined));
  // A paired phone hears at once, unless a page is open on the Mac: then the person may be sitting at it.
  later(`phone:${run.runId}:${toolCallId ?? event}`, stuckFor + (state.tabs.size ? settings.delaySeconds * 1000 : PHONE_DELAY_MS), async () => {
    if (isCurrent()) await (await import('@/lib/remote/push')).pushAlert(alert);
  });
  later(`away:${run.runId}:${toolCallId ?? event}`, stuckFor + settings.delaySeconds * 1000, () => (isCurrent() ? sendAway(alert) : undefined));
}

/** Answered at the desk, or the run ended: codes for its requests stop working. */
async function settleAlerts(runId: string): Promise<void> {
  dropReplyCodes((target) => target.runId === runId && (target.kind === 'review' || (target.kind === 'run' && target.toolCallId !== undefined && getParkedToolCall(target.toolCallId) === undefined)));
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

/** Long enough for a run that flickers between two states to settle. */
const PHONE_DELAY_MS = 2_000;

/** How long a run works before the person is told it still is. */
const LONG_RUN_MS = 30 * 60_000;

const HEADLINES: Record<AlertEvent, string> = {
  needsYou: 'Codoptic needs you',
  finished: 'Codoptic finished the work',
  stuck: 'Codoptic is stuck',
  scheduleFailing: 'A scheduled task keeps failing',
  budgetUsed: 'A token budget is nearly used up',
  stillGoing: 'Codoptic is still working',
};

function headline({ event, run }: Alert): string {
  return event === 'finished' && run.state === 'failed' ? 'Codoptic could not finish the work' : HEADLINES[event];
}

async function sendToMac(alert: Alert, settings: AlertSettings): Promise<void> {
  if (!settings.mac.enabled || !settings.mac.events[alert.event]) return;
  const name = (await givenName(alert.run.sessionId)) ?? alert.run.title;
  const notice: AlertNotice = { event: alert.event, title: headline(alert), text: redactSecretText(`${alert.run.projectName}: ${name}`).slice(0, 180) };
  for (const tab of state.tabs) tab.send(notice);
  // An open page that may show notifications does it itself, because a click there opens the run.
  if (![...state.tabs].some((tab) => tab.notify)) await notifyMac(notice.title, notice.text);
}

/** The name a run's notification keeps on the phone, so an answered one is replaced and not left asking. */
const sequenceFor = (runId: string, toolCallId?: string) => `codoptic-${createHash('sha256').update(`${runId}:${toolCallId ?? ''}`).digest('hex').slice(0, 16)}`;

/** The message for an alert, and what an answer to it would act on. Null target: it can only be read. */
export async function composeAlert(alert: Alert): Promise<{ message: AlertMessage; target: Omit<ReplyTarget, 'expiresAt'> | null }> {
  const { run, call, event } = alert;
  const base = { project: run.projectName, task: (await givenName(run.sessionId)) ?? run.title };
  const signal = getRunAbortSignal(run.runId);
  const live = signal !== undefined && !signal.aborted;
  if (alert.note !== undefined) {
    return { message: { ...base, headline: alert.urgent ? 'Codoptic needs you' : 'A note from Codoptic', body: alert.note, choices: [], urgent: alert.urgent === true }, target: live ? { kind: 'run', runId: run.runId } : null };
  }
  if (call?.yours) {
    return {
      message: {
        ...base,
        headline: 'Your turn on the live screen',
        body: `${call.yours}\nOpen the session in Codoptic, on your phone or Mac: the page is ready for you there. The agent carries on by itself when it is done.`,
        choices: [{ label: 'Done', say: 'APPROVE', tone: 'go' }, { label: 'Skip', say: 'DECLINE', tone: 'stop' }, { label: 'Stop', say: 'STOP', tone: 'stop' }],
        ownWords: 'Done says you have finished it. Skip lets the agent go on without it. Stop ends the run.',
        otherwise: call.expiresAt ? `Skipped at ${new Date(call.expiresAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })} if nobody does it, and the work carries on without it.` : 'The run waits for you.',
        urgent: true,
      },
      target: live ? { kind: 'run', runId: run.runId, toolCallId: call.toolCallId, waiting: true } : null,
    };
  }
  if (call && isServerQuestion(call.name)) {
    return {
      message: {
        ...base,
        headline: 'A tool server asks you something',
        body: `“${serverOf(call.name)}” asks: ${brief(String(call.input.message ?? ''), 400)}\nOpen Codoptic on your phone or Mac to answer.`,
        choices: [{ label: 'Decline', say: 'DECLINE', tone: 'stop' }, { label: 'Stop', say: 'STOP', tone: 'stop' }],
        ownWords: 'Decline gives the server no answer, and the work carries on. Stop ends the run. Other declines this and gives the agent your words as an instruction.',
        otherwise: call.expiresAt ? `Declined at ${new Date(call.expiresAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })} if nobody answers, and the work carries on without it.` : 'The run waits until you answer.',
        urgent: true,
      },
      target: live ? { kind: 'run', runId: run.runId, toolCallId: call.toolCallId, waiting: true } : null,
    };
  }
  if (call) {
    const { description, ...rest } = call.input;
    // The command's own description is said above it, as its reason.
    const command = requestText(call.name === 'run_command' && typeof description === 'string' && description.trim() ? rest : call.input);
    const purpose = call.name === 'run_command' && typeof description === 'string' && description.trim() ? ` It says why: “${brief(description, 160)}”` : '';
    return {
      message: {
        ...base,
        headline: folderQuestion(call.name)?.title ?? 'May the agent do this?',
        body: call.name === 'user_browser' ? 'It wants to do this in your browser, signed in as you.' : call.setup ? 'This has to be set up once at your Mac: open the conversation in Codoptic there.' : call.name === 'computer' ? 'It wants to do this on your Mac.' : `${call.name === 'run_command' ? 'It wants to run a command.' : `It wants to use ${call.name.replace(/_/g, ' ')}.`}${purpose}`,
        detail: command,
        choices: [
          // A permission of macOS can only be given at the Mac.
          ...(call.setup ? [] : [{ label: 'Approve', say: 'APPROVE', tone: 'go' as const }]),
          { label: 'Decline', say: 'DECLINE', tone: 'stop' },
          { label: 'Stop', say: 'STOP', tone: 'stop' },
        ],
        ownWords: 'Approve covers this one request. Stop ends the run. Other declines this and gives the agent your words as an instruction.',
        otherwise: call.expiresAt ? `Declined at ${new Date(call.expiresAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })} if nobody answers, and the work carries on without it.` : 'The run waits until you answer.',
        urgent: true,
      },
      target: live ? { kind: 'run', runId: run.runId, toolCallId: call.toolCallId, waiting: true } : null,
    };
  }
  if (event === 'stillGoing') {
    return {
      message: { ...base, headline: 'Still working', body: `It has been going for ${minutes(Date.now() - run.startedAt)}. Nothing is wrong.`, choices: [{ label: 'Stop', say: 'STOP', tone: 'stop' }], ownWords: 'Stop ends the run. Other gives the agent your words as an instruction.', urgent: false },
      target: live ? { kind: 'run', runId: run.runId } : null,
    };
  }
  const saved = live && run.state !== 'waiting' ? null : await readContinuation(run.sessionId, run.runId);
  const asked = saved && nextQuestion(saved);
  if (asked) return { message: questionMessage(base, asked), target: { kind: 'question', runId: run.runId, sessionId: run.sessionId, questionId: asked.question.id, waiting: true } };
  if (event === 'stuck') {
    return {
      message: { ...base, headline: alert.noProgress ? 'It is not getting further' : 'The model is not answering', body: run.note, choices: [{ label: 'Stop', say: 'STOP', tone: 'stop' }], ownWords: 'Codoptic keeps trying. Stop ends the run. Other gives the agent your words as an instruction.', urgent: false },
      target: live ? { kind: 'run', runId: run.runId } : null,
    };
  }
  const review = saved && run.state === 'waiting' ? await loadPendingValidation(run.runId).catch(() => null) : null;
  if (review) {
    const files = review.files.map((file) => {
      const { additions, deletions } = countChanges(unifiedDiff(file.path, file.beforeContent, file.afterContent));
      return `${file.path} +${additions} -${deletions}`;
    });
    const listed = files.length > 8 ? [...files.slice(0, 7), `and ${files.length - 7} more`] : files;
    return {
      message: {
        ...base,
        headline: 'Keep these changes?',
        body: [listed.join('\n'), run.answer && brief(run.answer, 220)].filter(Boolean).join('\n\n'),
        choices: [
          { label: 'Keep and check', say: 'KEEP', tone: 'go' },
          { label: 'Drop them', say: 'UNDO', tone: 'stop' },
        ],
        ownWords: 'Choose Other to write what to change.',
        otherwise: 'Nothing is lost if you wait.',
        urgent: true,
      },
      target: { kind: 'review', runId: run.runId, sessionId: run.sessionId, waiting: true },
    };
  }
  const plan = run.state === 'done' && saved?.planPath !== undefined;
  const facts = [run.filesChanged ? `${run.filesChanged} ${run.filesChanged === 1 ? 'file' : 'files'} changed` : '', run.endedAt ? minutes(run.endedAt - run.startedAt) : ''].filter(Boolean).join(', ');
  return {
    message: {
      ...base,
      headline: run.state === 'failed' ? 'The run failed' : run.state === 'waiting' ? 'Changes to review' : plan ? 'The plan is ready' : 'The run finished',
      body: [run.note, run.state === 'failed' ? '' : run.answer, facts && !plan && `${facts}.`].filter(Boolean).join('\n\n') || undefined,
      choices: plan ? [{ label: 'Build it', say: 'BUILD', tone: 'go' }] : [],
      ownWords: plan ? 'Choose Other to write what to change in the plan.' : saved ? 'Write what to do next, and the agent carries on in the same conversation.' : undefined,
      urgent: event === 'needsYou',
    },
    target: saved ? { kind: 'followUp', runId: run.runId, sessionId: run.sessionId } : null,
  };
}

const minutes = (ms: number) => (ms < 90_000 ? 'about a minute' : ms < 5_400_000 ? `${Math.round(ms / 60_000)} minutes` : `${(ms / 3_600_000).toFixed(1)} hours`);

/** What `tell_person` and the key prompt send: one note per text, so the same note is never sent twice for a run. */
const toldBefore = processShared('alerts.toldBefore', () => new Map<string, Set<string>>());
export type PersonNote = 'sent' | 'repeat' | 'missing';
export async function alertPerson(runId: string, text: string, urgency: 'normal' | 'urgent' = 'normal'): Promise<PersonNote> {
  const note = redactSecretText(text).replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!note) return 'missing';
  const key = createHash('sha256').update(note).digest('hex').slice(0, 16);
  const sent = toldBefore.get(runId) ?? new Set<string>();
  if (sent.has(key)) return 'repeat';
  const run = await readRunRecord(runId, (id) => getRunAbortSignal(id)?.aborted === false);
  if (!run) return 'missing';
  sent.add(key);
  toldBefore.set(runId, sent);
  const urgent = urgency === 'urgent';
  const alert: Alert = { event: urgent ? 'needsYou' : 'finished', run, note, urgent };
  await Promise.all([sendToMac(alert, await readAlertSettings()), import('@/lib/remote/push').then(({ pushAlert }) => pushAlert(alert)), sendAway(alert)]);
  return 'sent';
}

/** Said once when work goes on without getting further. It is not stopped: the person asked for that. */
export async function alertNoProgress(runId: string, note: string): Promise<void> {
  const run = await readRunRecord(runId, (id) => getRunAbortSignal(id)?.aborted === false);
  if (!run) return;
  const alert: Alert = { event: 'stuck', run: { ...run, note }, noProgress: true };
  await Promise.all([sendToMac(alert, await readAlertSettings()), import('@/lib/remote/push').then(({ pushAlert }) => pushAlert(alert)), sendAway(alert)]);
}

async function tellOfUse(settings: AlertSettings, secrets: Awaited<ReturnType<typeof readAlertSecrets>>, title: string, task: string, text: string): Promise<void> {
  const sends: Array<Promise<unknown>> = [];
  if (settings.mac.enabled && settings.mac.events.budgetUsed) {
    for (const tab of state.tabs) tab.send({ event: 'budgetUsed', title, text });
    if (![...state.tabs].some((tab) => tab.notify)) sends.push(notifyMac(title, text));
  }
  const message: AlertMessage = { headline: title, project: 'Budgets', task, body: text, choices: [], urgent: false };
  if (settings.ntfy.enabled && settings.ntfy.events.budgetUsed) sends.push(sendNtfy(settings, secrets, ntfyMessage(message)));
  if (settings.email.enabled && settings.email.events.budgetUsed) sends.push(sendEmail(settings, secrets, mailMessage(message)));
  // A paired phone hears of it as of a run that is stuck: work may be held up by it. A later note about the same one replaces the earlier.
  sends.push(import('@/lib/remote/push').then(async ({ pushToPhones }) => void (await pushToPhones({ title, body: text, path: '/phone', tag: `use:${task}` }, 'stuck'))));
  const failed = (await Promise.allSettled(sends)).find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}

/** Tells the person another agent's plan is at 80% of a window, or used up, as that agent reports it. Same channels and switch as a token budget. */
export async function alertAllowance(detail: { agent: string; window: string; level: 80 | 100; usedPercent: number; resetsAt?: number }): Promise<void> {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const title = detail.level === 100 ? `${detail.agent} has used up its allowance` : `${detail.agent} is near its allowance`;
  const when = detail.resetsAt ? ` It starts again ${new Date(detail.resetsAt).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })}.` : '';
  await tellOfUse(settings, secrets, title, detail.agent, `${detail.window}: ${Math.round(detail.usedPercent)}% used.${when}`);
}

type BudgetNotice = { level: 80 | 100; label: string; span: 'day' | 'week' | 'month'; used: number; estimated?: number; limit: number; resetsAt: number };

/** The words of a budget alert. A used figure that holds an estimate says so. */
export function budgetText(detail: BudgetNotice): string {
  const counted = detail.estimated ? (detail.estimated >= detail.used ? ' (estimated)' : ' (partly estimated)') : '';
  const when = detail.level === 100 ? ` It starts again ${new Date(detail.resetsAt).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })}.` : '';
  return `${detail.label} has used ${formatTokens(detail.used)}${counted} of its ${detail.span} limit of ${formatTokens(detail.limit)}.${when}`;
}

/**
 * Tells the person a token budget is at 80%, or used up. Same channels and settings as the other alerts. Nothing here names a key.
 */
export async function alertBudget(detail: BudgetNotice): Promise<void> {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const title = detail.level === 100 ? 'A token budget is used up' : HEADLINES.budgetUsed;
  const text = redactSecretText(budgetText(detail)).slice(0, 180);
  await tellOfUse(settings, secrets, title, detail.label, text);
}

/**
 * Tells the person a schedule has failed several times in a row. It goes through the same channels and settings as the other
 * alerts (Mac, ntfy, email), and the caller sends it once per run of failures. Nothing here names a model's answer or a key.
 */
export async function alertScheduleFailing(detail: { projectName: string; name: string; streak: number }): Promise<void> {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const title = HEADLINES.scheduleFailing;
  const text = redactSecretText(`${detail.projectName}: ${detail.name} failed ${detail.streak} times in a row. Open Codoptic to see why.`).slice(0, 180);
  const sends: Array<Promise<unknown>> = [];
  if (settings.mac.enabled && settings.mac.events.scheduleFailing) {
    for (const tab of state.tabs) tab.send({ event: 'scheduleFailing', title, text });
    if (![...state.tabs].some((tab) => tab.notify)) sends.push(notifyMac(title, text));
  }
  const message: AlertMessage = { headline: title, project: detail.projectName, task: detail.name, body: `It failed ${detail.streak} times in a row. Open Codoptic to see the last error and when it tries again.`, choices: [], urgent: false };
  if (settings.ntfy.enabled && settings.ntfy.events.scheduleFailing) sends.push(sendNtfy(settings, secrets, ntfyMessage(message)));
  if (settings.email.enabled && settings.email.events.scheduleFailing) sends.push(sendEmail(settings, secrets, mailMessage(message)));
  const failed = (await Promise.allSettled(sends)).find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}


async function sendAway(alert: Alert): Promise<void> {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const byNtfy = settings.ntfy.enabled && settings.ntfy.events[alert.event];
  const byEmail = settings.email.enabled && settings.email.events[alert.event];
  if (!byNtfy && !byEmail) return;
  const { message, target } = await composeAlert(alert);
  message.open = await (await import('@/lib/remote/push')).phoneAddress(alert.run.runId);
  const ntfyAnswers = byNtfy && settings.ntfy.replies && Boolean(secrets.ntfyReplyTopic);
  const account = byEmail && settings.email.replies ? mailAccount(settings, secrets) : null;
  // One code for both, so the first answer counts wherever it comes from.
  const code = target && (ntfyAnswers || account) ? openReplyCode(target) : undefined;
  const sends: Array<Promise<unknown>> = [];
  if (byNtfy) sends.push(sendNtfy(settings, secrets, ntfyMessage(message, code && ntfyAnswers ? { code, url: replyUrl(settings, secrets) } : undefined), sequenceFor(alert.run.runId, alert.call?.toolCallId)));
  if (byEmail) sends.push(sendEmail(settings, secrets, mailMessage(message, code && account ? { code, address: account.user } : undefined)));
  const results = await Promise.allSettled(sends);
  const failed = results.find((result) => result.status === 'rejected');
  if (code && results.every((result) => result.status === 'rejected')) takeReplyCode(code);
  else if (code) listen();
  if (failed) throw failed.reason;
  state.lastProblem = null;
}

const replyUrl = (settings: AlertSettings, secrets: AlertSecrets) => `${settings.ntfy.server.replace(/\/+$/, '')}/${secrets.ntfyReplyTopic}`;

/** Reads answers from wherever they can come, while something can be answered. */
export function listen(): void {
  void watcher().wake();
  phone().wake();
}

export function phone(): NtfyReplies {
  return (state.phone ??= new NtfyReplies({
    source: async () => {
      const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
      return settings.ntfy.enabled && settings.ntfy.replies && secrets.ntfyReplyTopic ? { server: settings.ntfy.server, topic: secrets.ntfyReplyTopic, token: secrets.ntfyToken } : null;
    },
    onReply: answerFromPhone,
  }));
}

/**
 * Applies a word from the phone. With its code it answers that request. Without one, only a single waiting request can take it,
 * and never a review of changes; more than one open means the person has to name it. A word sent before its request was shown
 * is a replay and does nothing.
 */
export async function answerFromPhone({ code: named, text, sentAt }: NtfyReply): Promise<void> {
  const usable = (code: string) => {
    const target = peekReplyCode(code);
    return target !== null && !sentBeforeOpened(target, sentAt);
  };
  if (named) {
    if (peekReplyCode(named) && !usable(named)) return;
    return answerWithCode(named, text);
  }
  const all = replyCandidates();
  const fresh = all.filter(usable);
  // Nothing new is open, but something was: this word is stale, so it does nothing.
  if (all.length && !fresh.length) return;
  if (fresh.length !== 1) return askWhich(text, fresh.slice(0, 3));
  const target = peekReplyCode(fresh[0]!);
  if (target?.kind === 'review') return tellPhone('Nothing was changed. Name the code on the alert to keep or drop changes.');
  return answerWithCode(fresh[0]!, text);
}

async function answerWithCode(code: string, text: string): Promise<void> {
  const target = peekReplyCode(code);
  const answer = await applyReply({ code, text: heldWords(text) }).catch((error: unknown) => {
    report(error);
    return 'Your answer arrived but could not be applied. Open Codoptic to answer.';
  });
  // Empty: the next question is on its way, and that says it.
  if (answer === '') return;
  const run = target && target.kind !== 'test' ? await readRunRecord(target.runId, () => true) : null;
  const name = run ? ((await givenName(run.sessionId)) ?? run.title) : undefined;
  await tellPhone(answer ?? 'That was already answered, or its time ran out.', target && peekReplyCode(code) === null ? sequenceFor(target.runId, target.toolCallId) : undefined, run ? `${run.projectName}: ${brief(name ?? run.title)}` : undefined);
}

const HELD_MS = 60 * 60_000;
/** Words kept while the person picks a conversation. The oldest goes first, so the list cannot grow without limit (F-15). */
const MAX_HELD = 50;
const HELD = /^WORDS-([0-9A-F]{8})$/;

/** The words a button stands for, when it was offered by askWhich. */
function heldWords(text: string): string {
  const id = HELD.exec(text)?.[1];
  return (id && state.held.get(id)?.text) || text;
}

/** Words that could be meant for more than one conversation: the person picks, and nothing has to be written twice. */
async function askWhich(text: string, codes: string[]): Promise<void> {
  if (!codes.length || !text.trim()) return tellPhone('Nothing is waiting for that answer.');
  const now = Date.now();
  for (const [id, words] of state.held) if (words.until < now) state.held.delete(id);
  while (state.held.size >= MAX_HELD) state.held.delete(state.held.keys().next().value as string);
  const id = randomBytes(4).toString('hex').toUpperCase();
  state.held.set(id, { text, until: now + HELD_MS });
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const runs = await Promise.all(codes.map((code) => readRunRecord(peekReplyCode(code)?.runId ?? '', () => true)));
  // The name the person gave the conversation tells two of them apart; the project says where it is.
  const names = await Promise.all(runs.map((run) => (run ? givenName(run.sessionId) : undefined)));
  const choices = codes.map((code, index) => ({ code, label: brief(names[index] ?? runs[index]?.title ?? `Conversation ${index + 1}`, 40), about: runs[index]?.projectName ?? 'No project' }));
  await sendNtfy(settings, secrets, {
    title: 'Who is this for?',
    message: redactSecretText([`“${brief(phoneText(text), 160)}”`, choices.map((choice, index) => `${index + 1}. ${choice.label} (${choice.about})`).join('\n'), 'Nothing has been sent yet.'].join('\n\n')),
    priority: 4,
    tags: ['raised_hand'],
    actions: choices.map((choice, index) => ({ action: 'http' as const, label: `${index + 1}. ${redactSecretText(choice.label)}`.slice(0, 40), url: replyUrl(settings, secrets), method: 'POST' as const, body: `${choice.code} WORDS-${id}`, clear: true as const })),
  }).catch(report);
}

/** Says what an answer did, and in which project. With a sequence it takes the place of the notification that asked. */
async function tellPhone(text: string, sequence?: string, about?: string): Promise<void> {
  const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
  const [title, ...rest] = text.split(/(?<=\.)\s/);
  await sendNtfy(settings, secrets, { title: title!.replace(/\.$/, ''), message: redactSecretText([rest.join(' '), about].filter(Boolean).join('\n\n')) || 'Codoptic', priority: 2, tags: [] }, sequence).catch(report);
}

export function watcher(): ReplyWatcher {
  return (state.watcher ??= new ReplyWatcher({
    account: async () => {
      const [settings, secrets] = await Promise.all([readAlertSettings(), readAlertSecrets()]);
      const account = mailAccount(settings, secrets);
      return account && settings.email.enabled && settings.email.replies && settings.email.to ? { account, owner: settings.email.to } : null;
    },
    onReply: async (reply) => {
      if (peekReplyCode(reply.code)) await noteSent({ by: 'email', what: 'Your reply arrived', ok: reply.text !== null, answer: reply.text === null ? 'Ignored: the mail server could not confirm it came from you.' : '' });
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
  // Characters that turn the direction of text around would show other words than were sent.
  if (reply.text) reply = { ...reply, text: reply.text.replace(/[\u202A-\u202E\u2066-\u2069]/g, '') };
  if (reply.text === null) return 'A reply was ignored. The mail server could not confirm it came from you, so nothing was changed. Answer in Codoptic instead.';
  if (target.kind === 'review' && reply.text !== null) {
    const decision = /^(keep( and check)?|yes|approve)[.!]?$/i.test(reply.text.trim()) ? 'confirm' : /^(undo|drop|no|decline)[.!]?$/i.test(reply.text.trim()) ? 'cancel' : null;
    if (decision) return takeReplyCode(reply.code) ? settleReview(target.sessionId ?? '', target.runId, decision) : null;
  }
  if (target.kind === 'question' || target.kind === 'followUp' || target.kind === 'review') return continueFrom(reply.code, target, reply.text);
  const action = readAction(reply.text);
  if (action.type === 'empty') return 'Your reply had no text above the quoted alert, so nothing was changed. Reply to the alert again, or answer in Codoptic.';
  if (action.type === 'unclear') return 'Nothing was changed. Your reply starts with an answer and says more under it, so it is not clear what you want. Reply to the alert again with only APPROVE, DECLINE or STOP, or with only the instruction.';
  takeReplyCode(reply.code);
  if (target.kind === 'test') return 'Your answer was received. Answers work.';
  return act(target, action);
}

/** An answer to a question, or a follow-up, for a run that has ended: it starts the conversation's next run. */
async function continueFrom(code: string, target: ReplyTarget, said: string): Promise<string | null> {
  const sessionId = target.sessionId ?? '';
  const text = said.trim().slice(0, 8_000);
  if (!text) return 'Your reply had no text above the quoted alert, so nothing was changed. Reply again, or answer in Codoptic.';
  const saved = await readContinuation(sessionId, target.runId);
  if (!saved) {
    takeReplyCode(code);
    return 'Nothing was changed. The conversation has moved on since that message.';
  }
  if (readAction(text).type === 'stop') {
    takeReplyCode(code);
    if (target.kind === 'review') return 'The changes are still waiting for you in Codoptic. Nothing was written.';
    return target.kind === 'question' ? 'The work stays paused. Answer its question in Codoptic when you want it to go on.' : 'The work had already ended, so there was nothing to stop.';
  }
  if (target.kind === 'question') {
    const question = saved.questions.find((item) => item.id === target.questionId);
    const answer = question && readClarificationAnswer(question, text);
    if (!question) return 'That question was already answered.';
    if (!answer) {
      const most = questionLabels(question).length;
      return question.allowMultiple ? `The answers are numbered 1 to ${most}. Send the numbers you want, or answer in words.` : `The answers are numbered 1 to ${most}. Send one number, or answer in words.`;
    }
    if (!takeReplyCode(code)) return null;
    const next = await answerQuestion(sessionId, target.runId, question.id, answer);
    if (!next) return 'That question was already answered.';
    if (nextQuestion(next)) {
      const run = await readRunRecord(target.runId, () => false);
      if (run) await sendAway({ event: 'needsYou', run });
      return '';
    }
    const result = await continueSession(sessionId, target.runId);
    return result.ok ? 'Answer received. The agent is carrying on.' : `Your answer is saved, but the work did not start. ${result.message}`;
  }
  if (!takeReplyCode(code)) return null;
  const build = saved.planPath !== undefined && /^build( it)?[.!]?$/i.test(text);
  const result = await continueSession(sessionId, target.runId, build ? { build: true } : text);
  if (result.ok && build) return 'The agent is building the plan.';
  return result.ok ? 'The agent has started on it.' : `The work did not start. ${result.message}`;
}

async function act(target: ReplyTarget, action: ReplyInstruction): Promise<string> {
  const { runId, toolCallId } = target;
  const live = getRunAbortSignal(runId);
  if (!live || live.aborted) return 'The work had already ended, so your reply changed nothing.';
  if (action.type === 'stop') {
    abortRun(runId, 'Stopped from an alert.');
    return 'The work was stopped.';
  }
  if (action.type === 'approve' || action.type === 'decline') {
    if (!toolCallId) return 'Nothing was changed. That alert had no request to approve or decline.';
    const answered = await answerToolCall(toolCallId, action.type === 'approve' ? { decision: 'approved', scope: 'once' } : { decision: 'rejected', reason: 'Declined by the person, away from the page.' });
    if (answered.status !== 200) return 'The request was no longer waiting, so your reply changed nothing.';
    return action.type === 'approve' ? 'The request was approved, once.' : 'The request was declined.';
  }
  // The instruction goes first, so the run finds it as soon as the refusal lets it go on.
  try {
    enqueueSteer(runId, action.text, 'steer');
  } catch (error) {
    return `Your instruction was not sent. ${(error as Error).message}`;
  }
  const declined = toolCallId ? (await answerToolCall(toolCallId, { decision: 'rejected', reason: 'Declined: the person answered with an instruction instead.' })).status === 200 : false;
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
    const code = settings.ntfy.enabled && settings.ntfy.replies && secrets.ntfyReplyTopic ? openReplyCode({ kind: 'test', runId: 'test' }) : undefined;
    const message: AlertMessage = { headline: 'Test', project: 'Codoptic', task: 'Alerts through ntfy work.', choices: [{ label: 'Got it', say: 'OK', tone: 'go' }], urgent: false };
    try {
      await sendNtfy(settings, secrets, ntfyMessage(message, code ? { code, url: replyUrl(settings, secrets) } : undefined), sequenceFor('test'));
    } catch (error) {
      if (code) takeReplyCode(code);
      throw error;
    }
    if (code) listen();
    return code ? 'Sent. Tap Got it on your phone to check that answers work.' : 'Sent. It should reach your phone in a few seconds.';
  }
  const account = settings.email.enabled && settings.email.replies ? mailAccount(settings, secrets) : null;
  const code = account ? openReplyCode({ kind: 'test', runId: 'test' }) : undefined;
  let refused: string[] = [];
  try {
    const message: AlertMessage = { headline: 'Test', project: 'Codoptic', task: 'Alerts by email work.', choices: code ? [{ label: 'Got it', say: 'OK', tone: 'go' }] : [], urgent: false };
    refused = await sendEmail(settings, secrets, mailMessage(message, code && account ? { code, address: account.user } : undefined));
  } catch (error) {
    if (code) takeReplyCode(code);
    throw error;
  }
  if (code) void watcher().wake();
  const turnedAway = new Set(refused.map((address) => address.toLowerCase()));
  const reached = alertAddresses(settings.email.to).filter((address) => !turnedAway.has(address.toLowerCase()));
  const said = `Sent to ${reached.join(', ')}.${refused.length ? ` The mail server refused ${refused.join(', ')}.` : ''}`;
  return code ? `${said} Reply to it to check that answers work.` : said;
}
