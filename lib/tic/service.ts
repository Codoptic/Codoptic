/** What the screens and channels use: one place that puts Tic's model, tools and records together. */
import { ensureLocalModel, LOCAL_PORT } from './localServer';
import { attachedFacts, TIC_MESSAGE_CHARS } from './attachments';
import { appleTools } from './connectors/apple';
import { googleTools } from './connectors/google';
import { mcpTools } from './connectors/mcp';
import type { TicTool } from './tool';
import { readAudit } from './audit';
import { factsOf, segment } from './context';
import { scheduleLearning } from './learn';
import { cloudSession, inBackground, localSession, NoLocalModel, ticModel } from './model';
import { answerApproval, lapseApprovals, runTic, type TicDeps } from './loop';
import { listRoutines, readRoutineHistory, RETRY_WAIT, routineTools, startTicScheduler, syncBuiltInRoutines, type RunRoutine } from './routines';
import { readSettings, saveSettings, type TicSettingsChange } from './settings';
import { appendEntry, firstTic, listTics, newId, readState, readThread, updateState } from './store';
import { busy, changed, endTurn, liveDelta, liveOf, startTurn, stopTurn, type LiveSnapshot, type LiveTurn } from './live';
import { conversationEntries, conversationGroups, pastConversations, visibleEntries, type PastConversation } from './conversations';
import { browserTools } from './tools/browser';
import { computerTools } from './tools/computer';
import { coreTools } from './tools/core';
import { workTools } from './tools/work';
import { liveWatchDeps, listWatches, startWatchScheduler, watchTools } from './watches';
import { QUEUE_MAX, TIC_USAGE_PROJECT, type Approval, type AuditRow, type Entry, type Queued, type Routine, type RoutineRun, type TicProfile, type TicSettings, type TicState, type Via, type Watch } from './types';
import type { WatchNotice } from './watches';
import { pushToPhones } from '@/lib/remote/push';
import { usageReport } from '@/lib/analytics/ledger';

export { busy };
export type { LiveSnapshot };

/** Keeps a model Tic started from being stopped as idle while it is in use. */
async function ensureRunning(endpoint = ''): Promise<void> {
  if (endpoint.includes(`:${LOCAL_PORT}`)) await ensureLocalModel();
}

/** Listing a tool server starts its program, so the list is kept for a few minutes. Each call still checks the tool again. */
let servers: { at: number; tools: Promise<TicTool[]> } | null = null;
function serverTools(): Promise<TicTool[]> {
  if (!servers || Date.now() - servers.at > 5 * 60_000) servers = { at: Date.now(), tools: mcpTools().catch(() => []) };
  return servers.tools;
}

/** Tokens Tic's model calls have used today, from the usage record they are kept under. */
export function ticTokensToday(): number {
  return usageReport({ days: 1, project: TIC_USAGE_PROJECT }).totals.tokens;
}

/** The model a Tic speaks with. Words are shown live only for a reply being written, never for background reading. */
function modelFor(settings: TicSettings, onDelta?: (delta: string) => void) {
  return ticModel({
    local: async () => {
      const choice = { endpoint: settings.localEndpoint, model: settings.localModel };
      // A model already running is used as it is; otherwise the one installed here is started.
      const running = await localSession(choice);
      if (running) return (await ensureRunning(running.endpoint), running);
      return (await ensureLocalModel()) ? localSession(choice) : null;
    },
    cloud: cloudSession,
    ...(onDelta ? { onDelta } : {}),
  });
}

/** A little after a conversation, what the person said about themselves is kept. */
async function learnLater(ticId: string): Promise<void> {
  scheduleLearning(ticId, { model: modelFor(await readSettings(ticId)) });
}

async function deps(ticId: string): Promise<TicDeps> {
  const settings = await readSettings(ticId);
  return {
    tokensToday: ticTokensToday,
    tools: [...coreTools(), ...routineTools(), ...appleTools(settings.apple?.on === true), ...googleTools(settings.google?.on === true),
      ...workTools(), ...browserTools(), ...computerTools(settings.mac?.on === true), ...watchTools(), ...(await serverTools())],
    model: modelFor(settings, (delta) => liveDelta(ticId, delta)),
    onWaiting: (id, approval) => void notify(id, 'Waiting for your yes', approval.preview, 'approval'),
  };
}

/** What Tic says unprompted, for the person's switches in notify. A routine that is none of these is always sent. */
export type Notice = 'brief' | 'checkin' | 'reminder' | 'approval' | 'routine';
const SWITCH: Partial<Record<Notice, 'briefs' | 'checkins' | 'reminders' | 'approvals'>> = { brief: 'briefs', checkin: 'checkins', reminder: 'reminders', approval: 'approvals' };
const allowedBy = (settings: TicSettings, notice: Notice): boolean => {
  const name = SWITCH[notice];
  return !name || settings.notify?.[name] !== false;
};

const minutesOf = (clock: string): number => {
  const [hours, minutes] = clock.split(':').map(Number);
  return hours! * 60 + minutes!;
};

/** Quiet hours may run past midnight. */
export function inQuietHours(span: TicSettings['quiet'], now = new Date()): boolean {
  if (!span) return false;
  const minute = now.getHours() * 60 + now.getMinutes();
  const from = minutesOf(span.from);
  const to = minutesOf(span.to);
  return from <= to ? minute >= from && minute < to : minute >= from || minute < to;
}

/** A line to the person's paired phones. The words stay short: the detail is read in the app. Quiet hours hold all but reminders. */
export async function notify(ticId: string, title: string, body: string, notice: Notice = 'routine'): Promise<void> {
  const settings = await readSettings(ticId).catch(() => null);
  if (!settings || !allowedBy(settings, notice)) return;
  if (notice !== 'reminder' && inQuietHours(settings.quiet)) return;
  await pushToPhones({ title, body: body.slice(0, 160), path: '/phone?tab=tic', tag: `tic-${ticId}` }).catch(() => 0);
}

const PAUSED_ANSWER = 'Tic is paused. Unpause it to carry on.';
const PAUSED_REPLY = 'Tic is paused, so it is not answering. Unpause it on the Mac to carry on.';
const HOUR_MS = 60 * 60_000;
/** When a channel was last told Tic is paused: once an hour is enough. */
const pausedTold = new Map<string, number>();

/** The one short reply a channel gets while paused, or nothing for the rest of the hour. */
function pausedReply(ticId: string): Entry | null {
  const now = Date.now();
  if (now - (pausedTold.get(ticId) ?? -Infinity) < HOUR_MS) return null;
  pausedTold.set(ticId, now);
  return { id: `paused_${now}`, at: now, role: 'tic', text: PAUSED_REPLY };
}

/** Turns for one Tic run one after another. A reply, a channel's message, a routine and an approval each wait their turn. */
const tails = new Map<string, Promise<void>>();
function inSlot<T>(ticId: string, job: () => Promise<T>): Promise<T> {
  const next = (tails.get(ticId) ?? Promise.resolve()).then(job);
  tails.set(ticId, next.then(() => undefined, () => undefined));
  return next;
}

/** What had been done since the turn began, from the audit rows, so a stopped turn can say so. */
async function stoppedNote(ticId: string, since: number): Promise<void> {
  const done = (await readAudit(ticId, 200)).filter((row) => row.at >= since && row.ok)
    .map((row) => `${row.tool.replace(/_/g, ' ')}${row.target ? ` (${row.target})` : ''}`);
  const text = done.length ? `Stopped. Already done in this turn: ${[...new Set(done)].join('; ')}.` : 'Stopped. Nothing had been changed in this turn.';
  await appendEntry(ticId, { role: 'note', text });
}

/** One turn: the live state, the stop button and the error note. Only ever run inside inSlot. */
async function turn<T>(ticId: string, work: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const live: LiveTurn = startTurn(ticId);
  try {
    return await work(live.controller.signal);
  } catch (error) {
    if (live.controller.signal.aborted) await stoppedNote(ticId, live.startedAt).catch(() => undefined);
    else {
      const why = error instanceof NoLocalModel ? error.message : `I couldn't finish that: ${error instanceof Error ? error.message : 'something went wrong'}`;
      await appendEntry(ticId, { role: 'note', text: why, failed: true });
    }
    return null;
  } finally {
    endTurn(ticId, live);
  }
}

/** Runs the messages that waited while Tic was busy, in order. Stops at pause, and keeps the rest for later. */
async function drain(ticId: string): Promise<void> {
  for (;;) {
    if ((await readSettings(ticId)).paused) return;
    const next = await updateState(ticId, (state): Queued | undefined => {
      const [head, ...rest] = state.queue ?? [];
      if (head) state.queue = rest;
      return head;
    });
    if (!next) return;
    const prepared = await deps(ticId);
    // A queued message with files keeps their flags: it was written with them, and the queue does not hold them.
    await turn(ticId, (signal) => runTic(ticId, { text: next.text, via: next.via, ...attachedFacts(next.text) }, prepared, signal));
    await learnLater(ticId);
  }
}

/** After a turn ends, whatever waited for it is run, still in turn. */
function afterTurn(ticId: string): void {
  void inSlot(ticId, () => drain(ticId)).catch(() => undefined);
}

/** Takes a message. Sent while Tic is busy, it waits in the queue and runs when the turn ends. */
export async function say(ticId: string, message: string, via: Via): Promise<{ queued: boolean }> {
  const words = message.trim().slice(0, TIC_MESSAGE_CHARS);
  if (!words) throw new Error('Say something first.');
  if ((await readSettings(ticId)).paused) throw new Error(PAUSED_ANSWER);
  if (busy(ticId)) {
    await updateState(ticId, (state) => {
      const queue = state.queue ?? [];
      if (queue.length >= QUEUE_MAX) throw new Error(`Tic already has ${QUEUE_MAX} messages waiting. Let them run first.`);
      state.queue = [...queue, { id: newId('q'), text: words, at: Date.now(), via }];
    });
    // The turn may have ended while this was being saved, with nothing left to run it.
    if (!busy(ticId)) afterTurn(ticId);
    return { queued: true };
  }
  void inSlot(ticId, async () => {
    await turn(ticId, async (signal) => runTic(ticId, { text: words, via, ...attachedFacts(words) }, await deps(ticId), signal));
    afterTurn(ticId);
    await learnLater(ticId);
  }).catch(() => undefined);
  return { queued: false };
}

/** Takes a message out of the queue before it runs. */
export const unqueue = (ticId: string, id: string) => updateState(ticId, (state) => {
  state.queue = (state.queue ?? []).filter((item) => item.id !== id);
});

/** A message answered before this returns: what channels send back. */
export async function ask(ticId: string, message: string, via: Via, facts: { private?: boolean; untrusted?: boolean } = {}): Promise<Entry | null> {
  if ((await readSettings(ticId)).paused) return pausedReply(ticId);
  return inSlot(ticId, async () => {
    const reply = await turn(ticId, async (signal) => runTic(ticId, { text: message.slice(0, 20_000), via, ...facts }, await deps(ticId), signal));
    afterTurn(ticId);
    await learnLater(ticId).catch(() => undefined);
    // Telegram and mail have no buttons, so the options are written out there.
    if (reply?.choices) return { ...reply, text: `${reply.text}\n\n${reply.choices.options.map((option) => `- ${option}`).join('\n')}` };
    return reply;
  });
}

export async function answer(ticId: string, approvalId: string, yes: boolean, remember: boolean, via: Via): Promise<{ ok: boolean; why?: string }> {
  if ((await readSettings(ticId)).paused) return { ok: false, why: PAUSED_ANSWER };
  return inSlot(ticId, async () => {
    const result = await turn(ticId, async (signal) => answerApproval(ticId, approvalId, yes, { remember, via }, await deps(ticId), signal));
    afterTurn(ticId);
    if (!result) return { ok: false, why: 'It could not be done.' };
    return result.ok ? { ok: true } : { ok: false, why: result.why };
  });
}

/** Stops the running turn. Messages still waiting are not run: their words are handed back to be sent or dropped. */
export async function stop(ticId: string): Promise<string[]> {
  const waiting = await updateState(ticId, (state) => {
    const texts = (state.queue ?? []).map((item) => item.text);
    state.queue = [];
    return texts;
  });
  stopTurn(ticId);
  return waiting;
}

/** A new conversation: what came before stays on screen but is no longer sent to a model. */
export async function startFresh(ticId: string): Promise<void> {
  if (busy(ticId)) throw new Error('Stop Tic first, then start fresh.');
  await appendEntry(ticId, { role: 'note', text: 'Started a new conversation. Memory and tasks carry over.', fresh: true });
}

export interface TicView {
  tics: TicProfile[];
  tic: TicProfile;
  entries: Entry[];
  approvals: Approval[];
  tasks: TicState['tasks'];
  memory: TicState['memory'];
  rules: TicState['rules'];
  routines: Routine[];
  /** Watches Codoptic checks on a timer, newest last. */
  watches: Watch[];
  history: RoutineRun[];
  settings: TicSettings;
  busy: boolean;
  /** This conversation holds private data, so it is read by the model on this Mac. */
  private: boolean;
  /** What Tic did that changed something or left this Mac, newest first. */
  activity: AuditRow[];
  /** The reply being written now, and the tool steps of this turn; null when Tic is not busy. Words are as written so far. */
  live: LiveSnapshot | null;
  /** Messages waiting for the turn to end, oldest first. */
  queued: Queued[];
  /** Past conversations, newest first, at most 30. */
  conversations: PastConversation[];
}

export async function ticView(wanted?: string): Promise<TicView> {
  const first = await firstTic();
  const tics = await listTics();
  const tic = tics.find((item) => item.id === wanted) ?? first;
  await lapseApprovals(tic.id);
  const [thread, state, routines, history, settings, watches] = await Promise.all([readThread(tic.id), readState(tic.id), listRoutines(tic.id), readRoutineHistory(tic.id, 30), readSettings(tic.id), listWatches(tic.id)]);
  const groups = conversationGroups(thread);
  const current = groups.at(-1) ?? [];
  return {
    tics, tic, settings, routines, watches, history, busy: busy(tic.id), live: liveOf(tic.id), private: factsOf(segment(thread)).private,
    activity: (await readAudit(tic.id, 50)).slice().reverse(),
    // Tool results stay on the Mac's disk; the screen gets what was said and what is waiting. Only the current conversation
    // is shown here; earlier ones are listed and read on their own.
    entries: visibleEntries(current).slice(-200),
    conversations: pastConversations(thread),
    queued: state.queue ?? [],
    approvals: state.approvals.filter((item) => item.status === 'waiting'), tasks: state.tasks, memory: state.memory, rules: state.rules,
  };
}

/** One earlier conversation, read only, by the id the list gave. Empty when there is no such conversation. */
export async function ticConversation(wanted: string | undefined, conversationId: string): Promise<{ entries: Entry[] }> {
  const first = await firstTic();
  const tic = (await listTics()).find((item) => item.id === wanted) ?? first;
  const entries = conversationEntries(await readThread(tic.id), conversationId);
  return { entries: entries ?? [] };
}

export async function changeSettings(ticId: string, change: TicSettingsChange): Promise<TicSettings> {
  const next = await saveSettings(ticId, change);
  // Pause means now, not after the reply that happens to be running.
  if (change.paused === true) stopTurn(ticId);
  await syncBuiltInRoutines(ticId);
  // Unpausing lets the messages that waited for it run.
  if (change.paused === false) afterTurn(ticId);
  changed(ticId);
  return next;
}

export const forgetMemory = (ticId: string, id: string) => updateState(ticId, (state) => { state.memory = state.memory.filter((item) => item.id !== id); });
export const editMemory = (ticId: string, id: string, words: string) => updateState(ticId, (state) => {
  const item = state.memory.find((entry) => entry.id === id);
  if (item && words.trim()) { item.text = words.trim().slice(0, 2_000); item.origin = 'you'; }
});
/** The person has read a remembered item and says it is right: from now on it goes into the prompt. */
export const confirmMemory = (ticId: string, id: string) => updateState(ticId, (state) => {
  const item = state.memory.find((entry) => entry.id === id);
  if (item) item.origin = 'you';
});
export const removeRule = (ticId: string, tool: string, target: string) => updateState(ticId, (state) => { state.rules = state.rules.filter((rule) => rule.tool !== tool || rule.target !== target); });
/** Only the person marks a task done. */
export const finishTask = (ticId: string, id: string, done: boolean) => updateState(ticId, (state) => {
  const task = state.tasks.find((item) => item.id === id);
  if (task) { task.status = done ? 'done' : 'open'; task.updatedAt = Date.now(); }
});
export const removeTask = (ticId: string, id: string) => updateState(ticId, (state) => { state.tasks = state.tasks.filter((item) => item.id !== id); });

/**
 * One background turn (brief, check-in or routine), with its model call on the background route. When the model failed
 * and the failed attempt changed nothing and sent nothing out, it gets one more try after a short wait. Anything it
 * already did is not repeated.
 */
async function backgroundTurn(ticId: string, routine: Routine): Promise<Entry | null> {
  const started = Date.now();
  const once = () => inBackground(() => ask(ticId, routine.instruction, routine.kind === 'checkin' ? 'checkin' : 'routine', { private: routine.private }));
  const reply = await once();
  if (reply) return reply;
  const modelFailed = (await readThread(ticId)).some((entry) => entry.at >= started && entry.role === 'note' && entry.failed === true);
  const changed = (await readAudit(ticId, 200)).some((row) => row.at >= started);
  if (!modelFailed || changed) return null;
  if (RETRY_WAIT.ms > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_WAIT.ms));
  return once();
}

export const runRoutine: RunRoutine = async (ticId, routine) => {
  if ((await readSettings(ticId)).paused) return { outcome: 'skipped', note: 'Paused by you.' };
  if (routine.kind === 'reminder') {
    await appendEntry(ticId, { role: 'tic', text: `Reminder: ${routine.instruction}`, via: 'routine', ...(routine.private ? { private: true } : {}) });
    await notify(ticId, 'Reminder', routine.instruction, 'reminder');
    await toChannels(ticId, 'Reminder', routine.instruction, 'reminder');
    return { outcome: 'ran' };
  }
  const notice: Notice = routine.kind === 'brief' ? 'brief' : routine.kind === 'checkin' ? 'checkin' : 'routine';
  const started = Date.now();
  const reply = await backgroundTurn(ticId, routine);
  if (!reply) return { outcome: 'failed', note: 'Tic could not finish it.' };
  // Saying there is nothing is a tool call, so no words have to be matched.
  if ((await readThread(ticId)).some((entry) => entry.at >= started && entry.toolName === 'nothing_to_report')) return { outcome: 'nothing' };
  await notify(ticId, routine.title, reply.text, notice);
  await toChannels(ticId, routine.title, reply.text, notice);
  return { outcome: 'ran' };
};

/**
 * A watch matched: Tic is woken once with the matched words marked as other people's (and private for mail). If no model
 * can answer, the phone still gets a line.
 */
async function wakeWatch(ticId: string, notice: WatchNotice): Promise<void> {
  const reply = await inBackground(() => ask(ticId, notice.text, 'routine', { private: notice.private, untrusted: true }));
  const body = reply?.text || notice.summary;
  await notify(ticId, notice.title, body, 'routine');
  await toChannels(ticId, notice.title, body, 'routine');
}

/** What Tic says unprompted also goes to the chat channels the person turned on, if its switch is on. */
async function toChannels(ticId: string, title: string, message: string, notice: Notice): Promise<void> {
  const settings = await readSettings(ticId);
  if (!allowedBy(settings, notice)) return;
  // Loaded when used: each channel also calls back into this file.
  if (settings.telegram?.on) await (await import('./channels/telegram')).sendToOwner(ticId, `${title}\n\n${message}`).catch(() => false);
  if (settings.email?.on) await (await import('./channels/email')).sendEmailToOwner(ticId, title, message).catch(() => false);
}

/** Once, when the server starts. */
export async function startTic(): Promise<void> {
  const tic = await firstTic();
  await syncBuiltInRoutines(tic.id);
  await startTicScheduler(runRoutine);
  startWatchScheduler(liveWatchDeps(wakeWatch));
  const settings = await readSettings(tic.id);
  if (settings.telegram?.on) (await import('./channels/telegram')).startTelegram(tic.id);
  else if (process.env.TIC_TELEGRAM_BOT_TOKEN) {
    // Never stops the start: a token Telegram refuses is simply not taken.
    await (await import('./channels/telegram')).adoptEnvToken(tic.id).catch(() => false);
  }
  if (settings.email?.on) (await import('./channels/email')).startEmail(tic.id);
}
