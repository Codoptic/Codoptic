import { isVisibleTic, sweepTryRuns } from './agents/tryRun';
/** What the screens and channels use: one place that puts Tic's model, tools and records together. */
import { ensureLocalModel, LOCAL_PORT } from './localServer';
import type { ProviderSession } from '@/lib/agent/providers';
import { attachedFacts, TIC_MESSAGE_CHARS } from './attachments';
import { appleTools } from './connectors/apple';
import { googleTools } from './connectors/google';
import { microsoftTools } from './connectors/microsoft';
import { appTools, offerFrom, serverCatalogue, type ServerCatalogue } from './connectors/mcp';
import { replyInChat, screenQuestions, type Channel } from './serverQuestions';
import { ticAppsPort } from './connectors/appsPort';
import { pluginsVersion } from '@/lib/plugins/changes';
import type { HandRequest, TicTool, ToolOutcome } from './tool';
import { readAudit } from './audit';
import { factsOf, segment } from './context';
import { scheduleLearning } from './learn';
import { currentUndo, offerReplaced, offerUndo } from './memoryUndo';
import { handoffTools, MAX_HANDS } from './tools/handoff';
import { imageTools } from './tools/image';
import { designTools } from './tools/design';
import { cloudSession, inBackground, localSession, NoLocalModel, SLOW_NOTE_MS, SLOW_WORDS, ticModel } from './model';
import { answerApproval, BACKGROUND_VIAS, lapseAndTell, lapseApprovals, markInterruptedApprovals, runTic, type TicDeps } from './loop';
import { agentTools, compareRestart, noticeRestartedComparisons, type AgentToolDeps } from './tools/agents';
import { allAgentCards, type AgentCard } from './agents/agentView';
import { pauseAgentForFailures } from './agents/failurePause';
import { withHandled } from './agents/handled';
import { withSkills } from './agents/agentSkills';
import { runExampleThroughLoop } from './agents/tryRun';
import { inOccurrence } from './agents/occurrence';
import { isAgentRun } from './agents/scope';
import { connectServerTools } from './tools/connectServer';
import { findServerTools } from './tools/findServer';
import { listConnections, type ConnectionView } from './connectors/connections';
import { briefFacts, type BriefFacts, briefPreferences, listRoutines, ON_TIME_MS, readRoutineHistory, RETRY_WAIT, routineTools, setBriefPreference, setRoutineHooks, setStreakAlert, startTicScheduler, syncBuiltInRoutines, FAILURE_LIMIT, type RunRoutine } from './routines';
import { runResearch } from './research';
import { createResearchKit } from './tools/research';
import { rateReply, type RateResult } from './feedback';
import { readSettings, saveSettings, type TicSettingsChange } from './settings';
import { appendEntry, firstTic, listTics, newId, purgeEndedPrivate, readState, readThread, setEntryDigest, updateState } from './store';
import { RULE_KINDS } from './policy';
import { busy, changed, currentTurn, endTurn, liveDelta, liveOf, settleText, recentRunsOf, type RunOutcome, standAsideFor, setWaiting, startTurn, stopTurn, type LiveSnapshot, type LiveTurn, type RunRecord } from './live';
import { isStopWords } from './channelWords';
import { answerJobWords, jobWords } from './jobWords';
import { jobViews, listJobs, recoverJobs, registerRestart, startJob, saveGoal, type Job, type TicJobView } from './jobs';
import { DEFAULT_GOAL_HOURS, DEFAULT_GOAL_TURNS, extendGoal, goalBudgetsOf, goalName, goalOutcomeWords, goalSession, nextTurnNumber, parseDecision, resumeGoalState, runGoal, waitForGoalAnswer, answerGoal, type CardEnd, type GoalState } from './goal';
import { checkFacts, followCount, progressOf } from './goalFacts';
import { judgeGoal } from '@/lib/code-space/runtime/goalJudge';
import { setGoalExtender, setGoalStarter } from './jobWords';
import { closeOpen } from './openMessages';
import { sendToChannel, settleReply, waitForReply } from './channelReplies';
import { conversationEntries, conversationGroups, pastConversations, visibleEntries, type PastConversation } from './conversations';
import { browserTools } from './tools/browser';
import { computerTools } from './tools/computer';
import { coreTools } from './tools/core';
import { learnedChannel } from './learnedRoute';
import { ticFilesFolder, workTools } from './tools/work';
import { tidyTools } from './tidy/tools';
import { scriptTools } from './tools/script';
import { downloadTools } from './tools/download';
import { installTools } from './tools/install';
import { withCalendarUndo } from './undo/calendar';
import { withReminderUndo } from './undo/reminders';
import { runOsascript } from './connectors/apple';
import { meetingTools } from './meetings/tools';
import { offerCutOffTidyUps } from './tidy/restart';
import { liveWatchDeps, listWatches, startWatchScheduler, watchTools } from './watches';
import { watchingView, type WatchingView } from './watching';
import { POLICY_MAX, QUEUE_MAX, TIC_USAGE_PROJECT, type Approval, type AuditRow, type BriefPreference, type Entry, type HandOut, type ReplyTo, type HandedFrom, type LearnedFact, type MemoryItem, type PolicyRule, type Queued, type Routine, type ScreenQuestion, type RoutineChannel, type RoutineRun, type TicProfile, type TicSettings, type TicState, type Via, type Watch } from './types';
import type { WatchNotice } from './watches';
import { phoneState, pushToPhones, type AlertKind } from '@/lib/remote/push';
import { GENERIC_APPROVAL, GENERIC_LAPSED, holdForMorning, sendMorning, type MorningDelivery } from './morning';
import { outageOpen, setOutageAlert, type OutageChannel } from './channels/outage';
import { readRemote } from '@/lib/remote/store';
import { localDay, usageReport, usageTokensByTag } from '@/lib/analytics/ledger';
import { exportFileName, exportMarkdown } from './exportMarkdown';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { asUsageRun, inUsageRun, limitState, nextMidnight, routineTag, USAGE_TAG, usageLines, type TicUsage } from './usage';
import { shared } from './shared';
import { draftSkill, listSkills, skillRef, withSaveMarks } from './skills';
import { draftFromRecording, recordingOf, type RecordingView } from './skillRecording';
import type { Skill, ViewEntry } from './skillFacts';
import { explainFailure } from './plainWords';

export { busy };
export type { LiveSnapshot };

/** Keeps a model Tic started from being stopped as idle while it is in use. */
async function ensureRunning(endpoint = '', onStart?: () => void): Promise<void> {
  if (endpoint.includes(`:${LOCAL_PORT}`)) await ensureLocalModel(undefined, onStart);
}

/**
 * Listing a tool server or an app starts its program or asks the app, so the list is kept for a few minutes, and dropped at once when
 * the Plugins page changes something. Each call still checks the tool again.
 */
interface ServerSource { catalogue: Promise<ServerCatalogue>; apps: Promise<TicTool[]> }
let servers: ({ at: number; version: number } & ServerSource) | null = null;
/** The whole list of the person's servers and apps, kept for a few minutes. Each turn cuts it again (turnServerTools). */
function serverSource(): ServerSource {
  const stale = !servers || Date.now() - servers.at > 5 * 60_000 || servers.version !== pluginsVersion();
  if (stale) {
    const deps = { apps: { port: ticAppsPort() }, questionFor: questionsOf };
    servers = { at: Date.now(), version: pluginsVersion(), catalogue: serverCatalogue(deps).catch(() => ({ built: [], failed: 0, remote: 0, waiting: 0, details: [] })), apps: appTools(deps).catch(() => []) };
  }
  return servers!;
}

/** Where a server's question is asked: in the chat of the run making the call (its own channel, not the latest turn's), or on the Tic screen. */
function questionsOf(ticId: string) {
  return {
    channel: (via: Via): Channel | null => chatOf(via),
    send: (channel: Channel, text: string) => sendOwnerOf(ticId, channel, text).catch(() => false),
  };
}

/** The names of the MCP tools this Tic has used in its own conversation, from the entries it keeps. Read only. */
async function usedMcpNames(ticId: string): Promise<Set<string>> {
  const names = new Set<string>();
  for (const entry of await readThread(ticId).catch(() => [])) {
    if (entry.toolName?.startsWith('mcp__')) names.add(entry.toolName);
    for (const call of entry.toolCalls ?? []) if (call.name.startsWith('mcp__')) names.add(call.name);
  }
  return names;
}

/**
 * The server and app tools offered in one turn: the kept list cut for this turn, with the tools this Tic used before and the
 * tools the message names first. `source` lets a test give its own list; the person's own list is used otherwise.
 */
export async function turnServerTools(ticId: string, message?: string, source: ServerSource = serverSource()): Promise<TicTool[]> {
  const [catalogue, apps] = await Promise.all([source.catalogue, source.apps]);
  const used = await usedMcpNames(ticId);
  const local = offerFrom(catalogue, { used, message }).tools;
  // A server the person added is also listed as a connected app, with the same tool names. The server's own copy is kept (it is the one
  // Codoptic approved and pinned); the app's copy would make the name appear twice, and loop.ts then drops both.
  const localNames = new Set(local.map((tool) => tool.spec.name));
  return [...local, ...apps.filter((tool) => !localNames.has(tool.spec.name))];
}

/** Every tool name a person may write a rule for. Built the same way as the tools Tic is given, without the tool servers. */
export function knownToolNames(): string[] {
  const all = [...coreTools(), ...routineTools(), ...appleTools(true), ...googleTools(true), ...microsoftTools(true), ...workTools(), ...findServerTools(), ...browserTools(), ...computerTools(true), ...watchTools(), ...imageTools(), ...designTools()];
  return [...new Set(all.map((tool) => tool.spec.name))].sort();
}

/** Tokens Tic's model calls have used today, from the usage record they are kept under. */
export function ticTokensToday(): number {
  return usageReport({ days: 1, project: TIC_USAGE_PROJECT }).totals.tokens;
}

/** The model a Tic speaks with. Words are shown live only for a reply being written, never for background reading. */
function modelFor(settings: TicSettings, live?: { onDelta: (delta: string) => void; onRetry: () => void; onLoading: (loading: boolean) => void; onSlow?: (slow: boolean) => void }) {
  return ticModel({
    local: async () => {
      const choice = { endpoint: settings.localEndpoint, model: settings.localModel };
      // A model already running is used as it is; otherwise the one installed here is started.
      const starting = () => live?.onLoading(true);
      try {
        const running = await localSession(choice);
        if (running) return (await ensureRunning(running.endpoint, starting), running);
        return (await ensureLocalModel(undefined, starting)) ? await localSession(choice) : null;
      } finally {
        live?.onLoading(false);
      }
    },
    cloud: cloudSession,
    ...(live ? { onDelta: live.onDelta, onRetry: live.onRetry, onSlow: live.onSlow } : {}),
  });
}

/** A little after a conversation, what the person said about themselves is kept. */
async function learnLater(ticId: string): Promise<void> {
  scheduleLearning(ticId, { model: modelFor(await readSettings(ticId)), announce: (id, facts) => void toChannelsLearned(id, facts), replaced: offerReplaced });
}

/** Learned facts go to the chat channels with Keep and Forget buttons, when the channel can show them. */
async function toChannelsLearned(ticId: string, facts: LearnedFact[]): Promise<void> {
  const settings = await readSettings(ticId).catch(() => null);
  if (!settings) return;
  // One channel only: the one the words came from, so a fact is never sent to both.
  const sources = new Set(facts.flatMap((fact) => fact.from));
  const thread = await readThread(ticId).catch(() => []);
  const channel = learnedChannel({
    fromSlack: thread.some((entry) => sources.has(entry.id) && entry.via === 'slack'),
    telegram: settings.telegram?.on === true && settings.telegram.chatId !== undefined,
    slack: settings.slack?.on === true && settings.slack.userId !== undefined,
  });
  if (channel === 'telegram') await (await import('./channels/telegram')).sendLearnedToOwner(ticId, facts).catch(() => false);
  if (channel === 'slack') await (await import('./channels/slack')).sendLearnedToOwner(ticId, facts).catch(() => false);
}

/** A plain question to the Tic's model, for agent drafting. Private conversations stay on this Mac, as every reply does. */
const askAgentModel = (settings: TicSettings) => async (prompt: string, context: { private: boolean }) => (await modelFor(settings)([{ role: 'user', content: prompt }], [], { private: context.private })).text;

/** What the agent tools need from the app: the model, the tools, and the real loop for one example. */
function agentDepsOf(settings: TicSettings, allTools: () => TicTool[]): AgentToolDeps {
  return { ask: askAgentModel(settings), connected: knownToolNames, allTools, runExample: (instruction, exampleTools, isPrivate) => runExampleThroughLoop({ instruction, tools: exampleTools, model: modelFor(settings), private: isPrivate }) };
}

/**
 * Compare on an agent's page: the comparison tool runs as a job (Jobs), so this returns at once with its first words. Progress, Stop
 * and the result are read from the job list.
 */
export async function compareAgentNow(ticId: string, runs: number, via: Via): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const { tools } = await deps(ticId);
  const tool = tools.find((item) => item.spec.name === 'compare_agent');
  if (!tool) return { ok: false, error: 'Compare is not available here.' };
  const outcome = await tool.run({ runs }, { ticId, via });
  return outcome.failed === true ? { ok: false, error: outcome.text } : { ok: true, text: outcome.text };
}

async function deps(ticId: string, message?: string): Promise<TicDeps> {
  const settings = await readSettings(ticId);
  const tools: TicTool[] = [...coreTools(), ...routineTools(), ...withReminderUndo(ticId, withCalendarUndo(ticId, appleTools(settings.apple?.on === true)), { runner: runOsascript }), ...meetingTools({ ticId }), ...googleTools(settings.google?.on === true, {}, settings.google?.apps), ...microsoftTools(settings.microsoft?.on === true, {}, settings.microsoft?.apps),
      ...workTools(), ...findServerTools(), ...browserTools(), ...computerTools(settings.mac?.on === true), ...watchTools(), ...imageTools(), ...designTools(), ...handoffTools(), ...tidyTools(), ...scriptTools(), ...downloadTools(), ...installTools(), ...agentTools(agentDepsOf(settings, () => tools)), ...connectServerTools(), ...(await turnServerTools(ticId, message))];
  return {
    tokensToday: ticTokensToday,
    onTokenLimit: (id) => { limitHit.add(id); },
    tools,
    model: modelFor(settings, {
      onDelta: (delta) => liveDelta(ticId, delta),
      onRetry: () => settleText(ticId),
      onLoading: (loading) => setWaiting(ticId, loading ? 'Loading the model on this Mac. This first reply takes a minute or two.' : undefined),
      onSlow: (slow) => setWaiting(ticId, slow ? SLOW_WORDS : undefined),
    }),
    // The same model for Tic's own questions: nothing of them is shown, and loading is shown only for the turn.
    quietModel: modelFor(settings),
    handoff: handoffFor(ticId, [ticId]),
    onWaiting: (id, approval, via) => {
      void approvalWaiting(id, approval, via);
    },
    onLapsed: pushLapsed,
  };
}

/** A request that waits for a yes: the phone hears of it as before, and a chat channel only when the request came from a background turn. */
export async function approvalWaiting(ticId: string, approval: Approval, via: Via): Promise<void> {
  await notify(ticId, 'Waiting for your yes', approval.preview, 'approval', { approvalId: approval.id, background: BACKGROUND_VIAS.has(via) }).catch(() => undefined);
  scheduleLapse(ticId, approval.expiresAt);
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

/** Extra facts about one line: its approval (its own tag, and checked again in the morning), or a channel that stopped. */
export interface NotifyExtra { approvalId?: string; /** The approval was asked for by a background turn (routine, goal, check-in), so no one was in the chat to see its card. */ background?: boolean; channel?: OutageChannel; alertKind?: AlertKind; /** Kept for the morning in quiet hours (a missed slot). */ hold?: boolean; /** The routine's own channel, used first in the morning. */ routineChannel?: RoutineChannel }

/** The phone switch a line answers to. A reminder is one the person asked for, so it ignores every switch. */
export function phoneKind(notice: Notice, alert?: AlertKind): AlertKind | undefined {
  if (notice === 'reminder') return undefined;
  return alert ?? (notice === 'approval' ? 'needs' : 'done');
}

/**
 * A line to the person's paired phones. The words stay short: the detail is read in the app. Quiet hours hold all but reminders.
 * What is held for approvals and broken channels waits for the morning (morning.ts), as one message. Other lines are dropped in quiet hours, as before.
 */
export async function notify(ticId: string, title: string, body: string, notice: Notice = 'routine', extra: NotifyExtra = {}): Promise<void> {
  const settings = await readSettings(ticId).catch(() => null);
  if (!settings || !allowedBy(settings, notice)) return;
  const important = notice === 'approval' || Boolean(extra.channel || extra.hold || extra.approvalId);
  if (notice !== 'reminder' && inQuietHours(settings.quiet)) {
    if (important) await holdForMorning(ticId, { title, body: body.slice(0, 160), ...(extra.approvalId ? { approvalId: extra.approvalId } : {}), ...(extra.background ? { background: true } : {}), ...(extra.channel ? { channel: extra.channel } : {}), ...(extra.alertKind ? { alertKind: extra.alertKind } : {}), ...(extra.routineChannel ? { routineChannel: extra.routineChannel } : {}) }).catch(() => undefined);
    return;
  }
  if (extra.approvalId) {
    // The card and its one note are already in the chat where the request was made, so nothing is written here. The phone hears as before;
    // a chat channel hears only when nobody was there to see the card.
    await pushToPhones({ title, body: body.slice(0, 160), path: '/phone?tab=tic', tag: `tic-approval-${extra.approvalId}` }, phoneKind(notice, extra.alertKind)).catch(() => 0);
    if (extra.background) await sendToChatChannels(ticId, GENERIC_APPROVAL, []);
    return;
  }
  // The phone's own switches: an approval is a "needs" push, and anything else Tic says unprompted is a "done" push.
  const kind = phoneKind(notice, extra.alertKind);
  const tag = extra.approvalId ? `tic-approval-${extra.approvalId}` : extra.channel ? `tic-${ticId}-channel-${extra.channel}` : `tic-${ticId}-${notice}`;
  if (important) {
    await reachNow(ticId, { title, body: body.slice(0, 160), kind, tag, ...(extra.approvalId ? { approvalId: extra.approvalId } : {}), ...(extra.channel ? { channel: extra.channel } : {}), ...(extra.routineChannel ? { routineChannel: extra.routineChannel } : {}) }, notice);
    return;
  }
  await pushToPhones({ title, body: body.slice(0, 160), path: '/phone?tab=tic', tag }, kind).catch(() => 0);
}

/**
 * The same route at any hour for what must not be missed (an approval, a missed routine, a broken channel): the note in the Tic chat
 * is written first, then the routine's own channel if it has one, else the paired phones, else a chat channel that is not broken.
 * With phones paired but this kind switched off, the chat note is all it gets. An approval's words never go to a chat channel.
 */
async function reachNow(ticId: string, line: { title: string; body: string; kind?: AlertKind; tag: string; path?: string; approvalId?: string; channel?: OutageChannel; routineChannel?: RoutineChannel }, notice: Notice): Promise<void> {
  try {
    await appendEntry(ticId, { role: 'note', text: `${line.title}: ${line.body}` });
  } catch {
    // The note did not land: the item is kept for the next pass, which writes it before any push.
    await holdForMorning(ticId, { title: line.title, body: line.body, ...(line.approvalId ? { approvalId: line.approvalId } : {}), ...(line.channel ? { channel: line.channel } : {}), ...(line.kind ? { alertKind: line.kind } : {}), ...(line.routineChannel ? { routineChannel: line.routineChannel } : {}) }).catch(() => undefined);
    return;
  }
  if (line.routineChannel && line.routineChannel !== 'all' && (await deliver(ticId, line.title, line.body, notice, line.routineChannel)) === undefined) return;
  const state = await phoneState(line.kind);
  if (state === 'off') return;
  if (state === 'on' && (await pushToPhones({ title: line.title, body: line.body, path: '/phone?tab=tic', tag: line.tag }, line.kind).catch(() => 0)) > 0) return;
  const approval = Boolean(line.approvalId);
  const words = approval ? (line.title.startsWith('No yes') ? GENERIC_LAPSED : GENERIC_APPROVAL) : `${line.title}: ${line.body}`;
  await sendToChatChannels(ticId, words, line.channel ? [line.channel] : []);
}

/** Sends to the first chat channel that is set up and not broken, skipping `exclude`. Returns true when one took it. */
async function sendToChatChannels(ticId: string, text: string, exclude: OutageChannel[]): Promise<boolean> {
  for (const channel of ['telegram', 'slack', 'whatsapp', 'email'] as const) {
    if (exclude.includes(channel) || (await outageOpen(ticId, channel))) continue;
    if (await sendOwnerOf(ticId, channel, text).catch(() => false)) return true;
  }
  return false;
}

const COULD_NOT_ANSWER = 'Tic could not answer just now. Try again in a moment.';
const PAUSED_ANSWER = 'Tic is paused. Unpause it to carry on.';
const PAUSED_REPLY = 'Tic is paused, so it is not answering. Unpause it on the Mac to carry on.';
const HOUR_MS = 60 * 60_000;
/** When a channel was last told Tic is paused: once an hour is enough. */
const pausedTold = shared('service.pausedTold', () => new Map<string, number>());
/** Tics whose daily token limit stopped a turn since a routine last looked: that routine is held, not done. */
const limitHit = shared('service.limitHit', () => new Set<string>());

/** The one short reply a channel gets while paused, or nothing for the rest of the hour. */
function pausedReply(ticId: string): Entry | null {
  const now = Date.now();
  if (now - (pausedTold.get(ticId) ?? -Infinity) < HOUR_MS) return null;
  pausedTold.set(ticId, now);
  return { id: `paused_${now}`, at: now, role: 'tic', text: PAUSED_REPLY };
}

/** Turns for one Tic run one after another. A reply, a channel's message, a routine and an approval each wait their turn. */
const tails = shared('service.tails', () => new Map<string, Promise<void>>());
function inSlot<T>(ticId: string, job: () => Promise<T>): Promise<T> {
  const next = (tails.get(ticId) ?? Promise.resolve()).then(job);
  tails.set(ticId, next.then(() => undefined, () => undefined));
  return next;
}

/** What had been done since the turn began, from the audit rows, so a stopped turn can say so. */
async function stoppedNote(ticId: string, since: number, redirected: boolean): Promise<void> {
  const done = (await readAudit(ticId, 200)).filter((row) => row.at >= since && row.ok)
    .map((row) => `${row.tool.replace(/_/g, ' ')}${row.target ? ` (${row.target})` : ''}`);
  const start = redirected ? 'Changed direction.' : 'Stopped.';
  const text = done.length ? `${start} Already done in this turn: ${[...new Set(done)].join('; ')}.` : `${start} Nothing had been changed in this turn.`;
  await appendEntry(ticId, { role: 'note', text });
}

/** One turn: the live state, the stop button and the error note. Only ever run inside inSlot. */
function chatOf(via: Via): Channel | null {
  return CHANNEL_VIA.has(via) ? (via as Channel) : null;
}

async function turn<T>(ticId: string, via: Via, work: (signal: AbortSignal) => Promise<T>, report?: { outcome?: RunOutcome }, external?: AbortSignal): Promise<T | null> {
  const live: LiveTurn = startTurn(ticId, via);
  // A job that owns this turn (a goal, say) can stop it: the turn's own stop does the rest.
  if (external) {
    if (external.aborted) live.controller.abort();
    else external.addEventListener('abort', () => live.controller.abort(), { once: true });
  }
  let outcome: RunOutcome = 'done';
  try {
    // A turn is a chat turn unless the work it belongs to (a brief, check-in, routine or watch) already named itself.
    return await inUsageRun(USAGE_TAG.chat, () => work(live.controller.signal));
  } catch (error) {
    if (live.controller.signal.aborted) {
      outcome = live.redirected ? 'redirected' : 'stopped';
      if (live.aside) stoodAside.add(ticId);
      else if (!live.merged) await stoppedNote(ticId, live.startedAt, live.redirected).catch(() => undefined);
    } else {
      outcome = 'failed';
      const why = error instanceof NoLocalModel ? error.message : explainFailure(error, "I couldn't finish that. Try again in a moment.");
      await appendEntry(ticId, { role: 'note', text: why, failed: true });
      // A job that owns the turn (a goal) gets the real error, so it can wait out a rate limit or the model on this Mac.
      if (external && !external.aborted) throw error;
    }
    return null;
  } finally {
    if (report) report.outcome = outcome;
    endTurn(ticId, live, outcome);
  }
}

/** Tics whose running check-in was stopped to answer the person. */
const stoodAside = new Set<string>();

/** What a Tic may hand on: the chain this run belongs to, and the way to hand a task on from it. */
function handoffFor(ticId: string, chain: string[]): NonNullable<TicDeps['handoff']> {
  return { chain, hand: (request) => handOver(ticId, chain, request) };
}

const failed = (error: string): ToolOutcome => ({ text: error, failed: true });

/**
 * Hands a task from one Tic to another of the person's. The receiving Tic runs it in its own chat, under its own rules, with
 * the asking chat's private data and its outside-words mark. A busy or paused Tic queues it. Its result comes back to the chat
 * that handed it, as words from outside. Never waits for the other Tic, so the asking turn ends at once.
 */
async function handOver(fromId: string, chain: string[], request: HandRequest): Promise<ToolOutcome> {
  if (chain.length - 1 >= MAX_HANDS) return failed(`This task has been handed on ${MAX_HANDS} times already, so it stops here. Ask the person to take it from here.`);
  // A private chat is kept nowhere: nothing from it goes into another Tic's chat either.
  if (factsOf(segment(await readThread(fromId))).incognito) return failed('This is a private chat, so Tic cannot hand anything on from it.');
  const tics = await listTics();
  const wanted = request.to.trim().toLowerCase();
  const target = tics.find((item) => item.name.trim().toLowerCase() === wanted);
  if (!target) return failed(`There is no Tic called “${request.to}”. The Tics are ${tics.map((item) => item.name).join(', ')}.`);
  // Never back to a Tic already holding the task, and never to the Tic itself (which is in the chain).
  if (chain.includes(target.id)) return failed(`${target.name} already has this task, so it is not handed back.`);
  const from = tics.find((item) => item.id === fromId);
  const handed: HandedFrom = {
    id: newId('hand'),
    from: fromId,
    fromName: from?.name ?? 'Another Tic',
    toName: target.name,
    chain: [...chain, target.id],
    private: factsOf(segment(await readThread(fromId))).private,
    task: request.task,
  };
  // Recorded before it queues or runs, so its result can never arrive before it is known.
  const hand: HandOut = { id: handed.id, toId: target.id, toName: target.name, task: request.task.slice(0, 500), private: handed.private, at: Date.now() };
  await updateState(fromId, (state) => { state.handsOut = [...(state.handsOut ?? []), hand]; });
  const task = request.context ? `${request.task}\n\nContext: ${request.context}` : request.task;
  const words = `Handed over by ${handed.fromName}: ${task}`;
  const settings = await readSettings(target.id);
  if (settings.paused || busy(target.id)) {
    try {
      await updateState(target.id, (state) => {
        const queue = state.queue ?? [];
        if (queue.length >= QUEUE_MAX) throw new Error(`${target.name} already has ${QUEUE_MAX} messages waiting. Let them run first.`);
        state.queue = [...queue, { id: newId('q'), text: words, at: Date.now(), via: 'tic', handed }];
      });
    } catch (error) {
      await updateState(fromId, (state) => { state.handsOut = (state.handsOut ?? []).filter((item) => item.id !== handed.id); });
      return failed(error instanceof Error ? error.message : 'It could not be handed over.');
    }
    if (!settings.paused && !busy(target.id)) afterTurn(target.id);
    return { text: settings.paused ? `${target.name} is paused, so the task waits in its queue until it is unpaused.` : `${target.name} is busy, so the task is queued and runs when it is free. ${target.name} will reply here when it is done.` };
  }
  void inSlot(target.id, () => runHanded(target.id, handed, words)).catch(() => undefined);
  return { text: `Handed to ${target.name}. ${target.name} will reply here when it is done.` };
}

/** One handed-over task run in the receiving Tic's own chat, then its result reported back. Runs inside the Tic's turn slot. */
async function runHanded(ticId: string, handed: HandedFrom, words: string): Promise<void> {
  const prepared = { ...(await deps(ticId)), handoff: handoffFor(ticId, handed.chain), textOnlyCards: true };
  const reply = await turn(ticId, 'tic', (signal) => runTic(ticId, { text: words, via: 'tic', untrusted: true, ...(handed.private ? { private: true } : {}) }, prepared, signal));
  await reportBack(ticId, handed, reply);
}

const RESULT_CHARS = 1_500;

/** The result goes into the chat that handed the task over. It is words from another Tic: outside words, and private if either side was. */
async function reportBack(ticId: string, handed: HandedFrom, reply: Entry | null): Promise<void> {
  const name = (await listTics()).find((item) => item.id === ticId)?.name ?? 'The other Tic';
  const isPrivate = handed.private || factsOf(segment(await readThread(ticId))).private;
  const said = reply?.text.trim() ? reply.text.trim().slice(0, RESULT_CHARS) : 'It stopped before it had an answer. Its chat shows what it did.';
  await settleHand(handed.from, handed.id, `${name} replied to: ${handed.task.slice(0, 200)}\n\n${said}\n\nOpen ${name}’s chat: /tic?tic=${ticId}`, { private: isPrivate, untrusted: true });
}

/** The words that end a hand-off that never ran, in the asking chat. */
const notDone = (handed: HandedFrom, why: string): string => `The task handed to ${handed.toName} was not done: ${handed.task.slice(0, 200)}. ${why}`;

/**
 * Ends one hand-off in the chat that handed it over: its record goes and one note is written. Returns false when it was
 * already ended, or the Tic that handed it over has been removed (a note must never bring it back).
 */
async function settleHand(fromId: string, handId: string, words: string, flags: { private: boolean; untrusted: boolean }): Promise<boolean> {
  if (!(await listTics()).some((item) => item.id === fromId)) return false;
  const ended = await updateState(fromId, (state) => {
    const had = (state.handsOut ?? []).some((item) => item.id === handId);
    state.handsOut = (state.handsOut ?? []).filter((item) => item.id !== handId);
    return had;
  });
  if (!ended) return false;
  await appendEntry(fromId, { role: 'note', text: words, ...(flags.untrusted ? { untrusted: true } : {}), ...(flags.private ? { private: true } : {}) });
  return true;
}

/** A Tic is removed: every hand-off waiting on it is ended in the chat that handed it over. Called before the removal. */
export async function dropHandsTo(receiverId: string): Promise<void> {
  const tics = await listTics();
  const receiver = tics.find((item) => item.id === receiverId);
  for (const tic of tics) {
    if (tic.id === receiverId) continue;
    for (const hand of (await readState(tic.id)).handsOut ?? []) {
      if (hand.toId !== receiverId) continue;
      await settleHand(tic.id, hand.id, `The task handed to ${receiver?.name ?? 'another Tic'} was not done, because ${receiver?.name ?? 'that Tic'} was removed: ${hand.task.slice(0, 200)}.`, { private: hand.private, untrusted: false });
    }
  }
}

/**
 * Once, when the server starts: a hand-off whose run was lost with the restart is ended in its chat, and one still queued is
 * kept and run, so nothing waits silently.
 */
export async function recoverHands(): Promise<void> {
  const tics = await listTics();
  for (const tic of tics) {
    // An approved action a restart cut off is marked unknown, and its chat says so: nothing runs again by itself. An action that is
    // running right now (a second start in this process) is never marked, so it is left as it is.
    if (!busy(tic.id)) await markInterruptedApprovals(tic.id).catch(() => undefined);
    // A request that went unanswered while Codoptic was off lapses now; the rest keep their timers.
    await lapseAndTell(tic.id, Date.now(), { onLapsed: pushLapsed }).catch(() => undefined);
    for (const item of (await readState(tic.id)).approvals.filter((approval) => approval.status === 'waiting')) scheduleLapse(tic.id, item.expiresAt);
    for (const hand of (await readState(tic.id)).handsOut ?? []) {
      const receiver = await readState(hand.toId);
      if ((receiver.queue ?? []).some((item) => item.handed?.id === hand.id) || busy(hand.toId)) continue;
      await settleHand(tic.id, hand.id, `Codoptic restarted before ${hand.toName} finished, so the task may not have been done: ${hand.task.slice(0, 200)}.`, { private: hand.private, untrusted: false });
    }
  }
  // A tidy-up a restart cut off is offered in the chat with Finish and Put it back (tidy/restart.ts).
  if (tics[0]) await offerCutOffTidyUps(tics[0].id).catch(() => 0);
  // Messages queued while a turn ran were in memory only before; any still waiting is run (drain stops at pause).
  for (const tic of tics) {
    if ((await readState(tic.id)).queue?.length) afterTurn(tic.id);
  }
}

/** The last push about lapsed requests per Tic: a burst of lapses is told once, not once each. */
const lapsePushed = shared('service.lapsePushed', () => new Map<string, number>());
const LAPSE_PUSH_GAP_MS = 60_000;

/**
 * The person is pushed once for a batch of lapses, at most once a minute per Tic. The chat shows each note, and a request made
 * from a channel gets one line back there (lapseAndTell in loop.ts).
 */
function pushLapsed(ticId: string, lapsed: Approval[] = []): void {
  void pushLapsedNow(ticId, lapsed);
}

/** The phone and chat lines for one batch of lapses. Resolves when they are sent (or held). */
function pushLapsedNow(ticId: string, lapsed: Approval[]): Promise<void> {
  return (async () => {
    // In quiet hours the lapses wait for the morning, where each is said as lapsed (morning.ts).
    const settings = await readSettings(ticId).catch(() => null);
    if (settings && inQuietHours(settings.quiet)) {
      for (const item of lapsed) await holdForMorning(ticId, { title: 'No yes came in time', body: `Nothing was done for: ${item.preview}`, approvalId: item.id, ...(item.background ? { background: true } : {}) }).catch(() => undefined);
      return;
    }
    // The chat note is the one lapseApprovals already wrote, so nothing is added to the chat here. The phone hears once per batch.
    const now = Date.now();
    if (settings && allowedBy(settings, 'approval') && (lapsePushed.get(ticId) ?? 0) + LAPSE_PUSH_GAP_MS <= now) {
      lapsePushed.set(ticId, now);
      await pushToPhones({ title: 'No yes came in time', body: 'Nothing was done for a request. Open Tic to ask again if you still want it.', path: '/phone?tab=tic', tag: `tic-${ticId}-lapsed` }, 'needs').catch(() => 0);
    }
    // A chat channel hears of a lapse only for a background request, once, and never on a channel lapseAndTell already told.
    if (lapsed.some((item) => item.background)) {
      const told = lapsed.flatMap((item) => (item.replyTo ? [item.replyTo.channel] : []));
      await sendToChatChannels(ticId, GENERIC_LAPSED, told);
    }
  })().catch(() => undefined);
}

/** Lapses the requests whose time is up and tells them as the person is told by the app and the phone (for the timers and the start-up check). */
export async function lapseRequests(ticId: string, now = Date.now()): Promise<Approval[]> {
  let sent: Promise<void> = Promise.resolve();
  const lapsed = await lapseAndTell(ticId, now, { onLapsed: (id, items) => void (sent = pushLapsedNow(id, items ?? [])) });
  await sent;
  return lapsed;
}

/** Lapses a request when its time is up, without anyone opening the page. */
function scheduleLapse(ticId: string, at: number): void {
  const timer = setTimeout(() => {
    void lapseAndTell(ticId, Date.now(), { onLapsed: pushLapsed }).catch(() => undefined);
  }, Math.max(0, at - Date.now()) + 1_000);
  timer.unref?.();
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
    if (next.handed) {
      await runHanded(ticId, next.handed, next.text);
      continue;
    }
    const prepared = await deps(ticId);
    // A queued message with files keeps their flags: it was written with them, and the queue does not hold them.
    const report: { outcome?: RunOutcome } = {};
    const reply = await turn(ticId, next.via, (signal) => runTic(ticId, { text: next.text, via: next.via, ...attachedFacts(next.text), ...(next.skill ? { skill: next.skill } : {}), ...(next.interrupted ? { interrupted: next.interrupted } : {}), ...(next.clientId ? { clientId: next.clientId } : {}), ...(next.card ? { card: next.card } : {}) }, { ...prepared, ...(next.replyTo ? { replyTo: next.replyTo } : {}) }, signal), report);
    // A chat channel waiting for this message gets its reply; a stop gives nothing, and a failure gives the usual line.
    const entry = reply ?? (report.outcome === 'failed' ? { id: newId('e'), at: Date.now(), role: 'tic' as const, text: COULD_NOT_ANSWER, failed: true } : null);
    const waiting = next.waitId ? settleReply(next.waitId, entry) : false;
    // No channel is waiting (for example, after a restart): the reply goes back to the chat the message came from, and the message is closed.
    if (!waiting && next.replyTo && entry?.text) await sendToChannel(ticId, next.replyTo, entry.text).catch(() => false);
    if (!waiting && next.openKey) await closeOpen(ticId, next.openKey);
    await learnLater(ticId);
  }
}

/** After a turn ends, whatever waited for it is run, still in turn. */
function afterTurn(ticId: string): void {
  void inSlot(ticId, () => drain(ticId)).catch(() => undefined);
}

/** The chat channels that have an owner: the person's own chat with Tic there. */
export type OwnerChannel = 'telegram' | 'slack' | 'whatsapp' | 'email';
const CHANNEL_VIA = new Set<string>(['telegram', 'slack', 'whatsapp', 'email']);

/** Sends one line to a channel's owner. False when the channel is not on, or did not take it. */
export async function sendOwnerOf(ticId: string, channel: OwnerChannel, text: string): Promise<boolean> {
  const settings = await readSettings(ticId);
  if (channel === 'telegram') return settings.telegram?.on ? (await import('./channels/telegram')).sendToOwner(ticId, text).catch(() => false) : false;
  if (channel === 'slack') return settings.slack?.on ? (await import('./channels/slack')).sendSlackToOwner(ticId, text).catch(() => false) : false;
  if (channel === 'whatsapp') return settings.whatsapp?.on ? (await import('./channels/whatsapp')).sendWhatsAppToOwner(ticId, text).catch(() => false) : false;
  return settings.email?.on ? (await import('./channels/email')).sendEmailToOwner(ticId, 'Tic', text).catch(() => false) : false;
}

/** The note for a message that has waited behind a reply. The local words are added only when a model on this Mac is answering. */
export const queuedSlowNote = (onThisMac: boolean): string => (onThisMac ? 'Tic is still working on your earlier message. It is answering on this Mac, which can be slow.' : 'Tic is still working on your earlier message.');

/** After SLOW_NOTE_MS, a message still in the queue gets one note in the chat. If it came from a chat channel, the note goes back there too, once. */
export function scheduleSlowQueueNote(ticId: string, queueId: string): void {
  const timer = setTimeout(() => {
    void (async () => {
      const item = (await readState(ticId)).queue?.find((entry) => entry.id === queueId);
      if (!item) return;
      const onThisMac = factsOf(segment(await readThread(ticId))).private === true;
      const text = queuedSlowNote(onThisMac);
      await appendEntry(ticId, { role: 'note', text });
      if (CHANNEL_VIA.has(item.via)) await sendOwnerOf(ticId, item.via as OwnerChannel, text).catch(() => false);
    })().catch(() => undefined);
  }, SLOW_NOTE_MS);
  timer.unref?.();
}

/** Takes a message. Sent while Tic is busy, it waits in the queue and runs when the turn ends. */
export async function say(ticId: string, message: string, via: Via, skillId?: string, interrupted?: string, clientId?: string, card?: string): Promise<{ queued: boolean }> {
  // A chosen how-to is read now, so a message waiting in the queue carries the steps it was sent with.
  const chosen = skillId ? await skillRef(ticId, skillId) : undefined;
  const typed = message.trim().slice(0, TIC_MESSAGE_CHARS);
  // A goal waiting for the person's answer takes this message as the answer, unless it is a stop.
  if (typed && !isStopWords(typed) && answerGoal(ticId, typed)) return { queued: false };
  // Job words (what is running, stop a job, extend, keep working until ...) are answered from the list, with no model turn.
  const asked = typed && !isStopWords(typed) ? jobWords(typed) : null;
  if (asked) {
    const text = await answerJobWords(ticId, asked);
    if (text !== null) {
      await appendEntry(ticId, { role: 'you', text: typed, via });
      await appendEntry(ticId, { role: 'tic', text, via });
      return { queued: false };
    }
  }
  const words = typed || (chosen ? `Use “${chosen.name}”.` : '');
  if (!words) throw new Error('Say something first.');
  if ((await readSettings(ticId)).paused) throw new Error(PAUSED_ANSWER);
  if (busy(ticId)) {
    let queuedId = '';
    await updateState(ticId, (state) => {
      const queue = state.queue ?? [];
      if (queue.length >= QUEUE_MAX) throw new Error(`Tic already has ${QUEUE_MAX} messages waiting. Let them run first.`);
      const item = { id: newId('q'), text: words, at: Date.now(), via, ...(chosen ? { skill: chosen } : {}), ...(interrupted ? { interrupted } : {}), ...(clientId ? { clientId } : {}), ...(card ? { card } : {}) };
      queuedId = item.id;
      state.queue = [...queue, item];
    });
    scheduleSlowQueueNote(ticId, queuedId);
    standAsideFor(ticId, via);
    // The turn may have ended while this was being saved, with nothing left to run it.
    if (!busy(ticId)) afterTurn(ticId);
    return { queued: true };
  }
  void inSlot(ticId, async () => {
    await turn(ticId, via, async (signal) => runTic(ticId, { text: words, via, ...attachedFacts(words), ...(chosen ? { skill: chosen } : {}), ...(interrupted ? { interrupted } : {}), ...(clientId ? { clientId } : {}), ...(card ? { card } : {}) }, await deps(ticId, words), signal));
    afterTurn(ticId);
    await learnLater(ticId);
  }).catch(() => undefined);
  return { queued: false };
}

/**
 * Change direction: stops the run that is going and makes this message the next to run, ahead of anything queued. Stop
 * stays as it was. With nothing running, the message simply runs now.
 */
export async function redirect(ticId: string, message: string, via: Via, skillId?: string, clientId?: string, card?: string): Promise<{ queued: boolean }> {
  const chosen = skillId ? await skillRef(ticId, skillId) : undefined;
  const words = message.trim().slice(0, TIC_MESSAGE_CHARS) || (chosen ? `Use “${chosen.name}”.` : '');
  if (!words) throw new Error('Say something first.');
  if ((await readSettings(ticId)).paused) throw new Error(PAUSED_ANSWER);
  if (!busy(ticId)) return say(ticId, words, via, skillId, undefined, clientId, card);
  await updateState(ticId, (state) => {
    const queue = state.queue ?? [];
    if (queue.length >= QUEUE_MAX) throw new Error(`Tic already has ${QUEUE_MAX} messages waiting. Let them run first.`);
    state.queue = [{ id: newId('q'), text: words, at: Date.now(), via, redirect: true, ...(chosen ? { skill: chosen } : {}), ...(clientId ? { clientId } : {}), ...(card ? { card } : {}) }, ...queue];
  });
  stopTurn(ticId, { redirect: true });
  // The turn may have ended while this was being saved, with nothing left to run it.
  if (!busy(ticId)) afterTurn(ticId);
  return { queued: true };
}

/** Takes a message out of the queue before it runs. A hand-off taken out is reported to the chat that handed it over. */
export async function unqueue(ticId: string, id: string): Promise<void> {
  const removed = await updateState(ticId, (state) => {
    const item = (state.queue ?? []).find((entry) => entry.id === id);
    state.queue = (state.queue ?? []).filter((entry) => entry.id !== id);
    return item;
  });
  if (removed?.handed) await settleHand(removed.handed.from, removed.handed.id, notDone(removed.handed, 'It was taken out of the queue before it ran.'), { private: removed.handed.private, untrusted: false });
}

/** A message answered before this returns: what channels send back. */
export async function ask(ticId: string, message: string, via: Via, facts: { private?: boolean; untrusted?: boolean } = {}, options: { preferences?: string[]; sayFailure?: boolean; report?: { outcome?: RunOutcome }; signal?: AbortSignal; replyTo?: ReplyTo } = {}): Promise<Entry | null> {
  if ((await readSettings(ticId)).paused) return pausedReply(ticId);
  standAsideFor(ticId, via);
  return inSlot(ticId, async () => {
    const report = options.report ?? {};
    const reply = await turn(ticId, via, async (signal) => runTic(ticId, { text: message.slice(0, 20_000), via, ...facts }, { ...(await deps(ticId, message)), ...(options.preferences?.length ? { briefPreferences: options.preferences } : {}), ...(options.replyTo ? { replyTo: options.replyTo } : {}) }, signal), report, options.signal);
    afterTurn(ticId);
    await learnLater(ticId).catch(() => undefined);
    // Telegram and mail have no buttons, so the options are written out there.
    if (reply?.choices) return { ...reply, text: `${reply.text}\n\n${reply.choices.options.map((option) => `- ${option}`).join('\n')}` };
    // A chat channel asks to be told in words when the model failed, so the person is not left with nothing. A stop or a change
    // of direction is not a failure: the owner chose it, so it stays null. Other callers keep null for any failure.
    if (!reply && options.sayFailure && report.outcome === 'failed') return { id: newId('e'), at: Date.now(), role: 'tic', text: COULD_NOT_ANSWER, failed: true };
    return reply;
  });
}

export async function answer(ticId: string, approvalId: string, yes: boolean, remember: boolean, via: Via, only?: string[]): Promise<{ ok: boolean; why?: string }> {
  if ((await readSettings(ticId)).paused) return { ok: false, why: PAUSED_ANSWER };
  standAsideFor(ticId, via);
  return inSlot(ticId, async () => {
    // An approved hand-off keeps the chain it was asked in: its loop and hop limits still hold.
    const chain = (await readState(ticId)).approvals.find((item) => item.id === approvalId)?.chain;
    const base = await deps(ticId);
    const result = await turn(ticId, via, async (signal) => answerApproval(ticId, approvalId, yes, { remember, via, ...(only ? { only } : {}) }, chain ? { ...base, handoff: handoffFor(ticId, chain) } : base, signal));
    afterTurn(ticId);
    if (!result) return { ok: false, why: 'It could not be done.' };
    return result.ok ? { ok: true } : { ok: false, why: result.why };
  });
}

/** Stops the running turn. Messages still waiting are not run: their words are handed back to be sent or dropped. */
export async function stop(ticId: string): Promise<string[]> {
  const waiting = await updateState(ticId, (state) => {
    const items = state.queue ?? [];
    state.queue = [];
    return items;
  });
  // A waiting hand-off is never handed back to the composer: its asking chat is told it was not done.
  for (const item of waiting) {
    if (item.handed) await settleHand(item.handed.from, item.handed.id, notDone(item.handed, 'It was stopped before it started.'), { private: item.handed.private, untrusted: false });
    if (item.waitId) settleReply(item.waitId, null);
  }
  stopTurn(ticId);
  return waiting.filter((item) => !item.handed).map((item) => item.text);
}

/**
 * What a stop says, in plain words: what the run had already done (from the log), the step that was running, and what was
 * dropped from the queue. It never says the log is empty; a person reads this, not a list of rows.
 */
async function stopLine(ticId: string, since: number, dropped: number, running?: string): Promise<string> {
  const done = [...new Set((await readAudit(ticId, 200)).filter((row) => row.at >= since && row.ok)
    .map((row) => `${row.tool.replace(/_/g, ' ')}${row.target ? ` (${row.target})` : ''}`))];
  const doing = running?.replace(/_/g, ' ');
  const droppedText = dropped ? ` ${dropped} waiting ${dropped === 1 ? 'message was' : 'messages were'} dropped.` : '';
  if (done.length) return `Stopped. Done before the stop: ${done.join('; ')}.${doing ? ` I was in the middle of ${doing}.` : ''}${droppedText} The rest was not finished.`;
  return `Stopped. ${doing ? `I was in the middle of ${doing}, and hadn't` : "I hadn't"} finished anything yet.${droppedText}`;
}

/** Words that change the work itself. Any other message while Tic is busy is added to what it is doing, not a replacement. */
const REPLACES = /^\s*(actually|instead|forget (that|it)|scratch that|change of plan|no,? wait|no,? instead)\b/i;
/** Messages that arrive this soon after the first, before Tic has done any step, are answered together. */
const BURST_MS = 2_000;
/** The words a channel sent to start the turn that is running, so a merged message can carry them. */
const opening = shared('service.opening', () => new Map<string, { text: string; at: number }>());

/**
 * A chat channel's message, sent without waiting in the channel. Idle: it is asked as normal. Busy: a stop word stops the run
 * and says what was done; a message that replaces the work changes direction, and its reply comes back on `reply`; a message
 * sent within two seconds, before Tic has done a step, is merged with the first into one run; any other message is added to
 * what Tic is doing and read at its next step, and the channel is told it was noted.
 */
export async function channelMessage(ticId: string, message: string, via: Via, facts: { private?: boolean; untrusted?: boolean } = {}, options: { sayFailure?: boolean; replyTo?: ReplyTo; openKey?: string; about?: string; quoted?: string } = {}, askNow: typeof ask = ask): Promise<{ text?: string; reply?: Promise<Entry | null> }> {
  const words = message.trim().slice(0, TIC_MESSAGE_CHARS);
  // A server's question waiting in this chat takes the reply first; a stop still stops, as it always has.
  const chat = chatOf(via);
  if (chat) {
    const waiting = (await readState(ticId)).approvals.filter((item) => item.status === 'waiting').map((item) => ({ id: item.id, preview: item.preview, at: item.createdAt }));
    const reply = replyInChat(ticId, chat, message, { ...(options.quoted ? { quoted: options.quoted } : {}), approvals: waiting });
    if (reply.kind === 'answered') return { text: reply.reply };
  }
  // A goal waiting for the person's answer takes this message as the answer, unless it is a stop.
  if (!isStopWords(message) && answerGoal(ticId, words)) return { text: 'Thanks. Carrying on with the same goal.' };
  // Questions about jobs and stopping one by name are answered here, from the list, with no model turn.
  const asked = jobWords(message);
  if (asked) {
    const text = await answerJobWords(ticId, asked);
    if (text !== null) return { text };
  }
  // What the message replies to is told to Tic beside the person's words, never inside them: put in front, it hid "stop" (31 Dec 2026).
  if (options.about && !isStopWords(message) && !(await readSettings(ticId)).paused) {
    await appendEntry(ticId, { role: 'note', text: options.about, shown: '', via, ...(facts.private ? { private: true } : {}) });
  }
  if (!busy(ticId) || (await readSettings(ticId)).paused) {
    opening.set(ticId, { text: words, at: Date.now() });
    return { reply: askNow(ticId, message, via, facts, options) };
  }
  if (isStopWords(message)) {
    const live = currentTurn(ticId);
    const since = live?.startedAt ?? Date.now();
    const running = live?.steps.find((step) => !step.done)?.tool;
    const dropped = (await readState(ticId)).queue?.length ?? 0;
    await stop(ticId);
    return { text: await stopLine(ticId, since, dropped, running) };
  }
  const live = currentTurn(ticId);
  const first = opening.get(ticId);
  const replaces = REPLACES.test(words);
  if (!replaces && live && live.steps.length === 0 && Date.now() - live.startedAt < BURST_MS && first && first.at >= live.startedAt - 50) {
    opening.delete(ticId);
    return queueWords(ticId, `${first.text}\n${words}`, via, { merge: true, replyTo: options.replyTo, openKey: options.openKey });
  }
  if (!replaces) {
    await appendEntry(ticId, { role: facts.untrusted ? 'note' : 'you', text: words, via, ...(facts.untrusted ? { untrusted: true } : {}), ...(facts.private ? { private: true } : {}) });
    return { text: 'Noted. I will take it in with what I am doing.' };
  }
  return queueWords(ticId, words, via, { replyTo: options.replyTo, openKey: options.openKey });
}

/** Puts a message next in line ahead of the run that is going, and stops that run. `merge` keeps its note out of the thread. */
async function queueWords(ticId: string, words: string, via: Via, { merge = false, replyTo, openKey }: { merge?: boolean; replyTo?: ReplyTo; openKey?: string }): Promise<{ text?: string; reply?: Promise<Entry | null> }> {
  const waitId = newId('w');
  const reply = waitForReply(waitId);
  try {
    await updateState(ticId, (state) => {
      const queue = state.queue ?? [];
      if (queue.length >= QUEUE_MAX) throw new Error(`Tic already has ${QUEUE_MAX} messages waiting. Let them run first.`);
      state.queue = [{ id: newId('q'), text: words, at: Date.now(), via, redirect: true, waitId, ...(replyTo ? { replyTo } : {}), ...(openKey ? { openKey } : {}) }, ...queue];
    });
  } catch (error) {
    settleReply(waitId, null);
    return { text: error instanceof Error ? error.message : 'Tic could not take that message just now.' };
  }
  stopTurn(ticId, { redirect: true, merge });
  // The turn may have ended while this was being saved, with nothing left to run it.
  if (!busy(ticId)) afterTurn(ticId);
  return merge ? { reply } : { text: 'Got it, changing direction.', reply };
}

/**
 * A new conversation: what came before stays on screen but is no longer sent to a model. A private chat learns nothing and
 * writes no memory, and is left out of history and search. Once a newer conversation starts, a private chat's words and
 * its notes are removed from this Mac.
 */
export async function startFresh(ticId: string, privateChat = false): Promise<void> {
  if (busy(ticId)) throw new Error('Stop Tic first, then start fresh.');
  await appendEntry(ticId, privateChat
    ? { role: 'note', text: 'A private chat starts here. Do not learn from it or remember anything from it. Memory and tasks you already have still apply.', shown: 'Private chat. Tic does not learn from it or keep memories from it. It is left out of history and search, and is removed from this Mac when your next chat starts.', fresh: true, incognito: true }
    : { role: 'note', text: 'Started a new conversation. Memory and tasks carry over.', fresh: true });
  // Only now, with the new start in place, is the old private chat no longer the newest conversation, and so can go.
  await purgeEndedPrivate(ticId);
}

/** The person adds or changes a rule for one tool or one kind. Only the app can call this, never a tool or a model. */
export function addPolicy(ticId: string, scope: PolicyRule['scope'], effect: PolicyRule['effect']): Promise<void> {
  if ('tool' in scope && !knownToolNames().includes(scope.tool)) throw new Error(`Tic has no tool called ${scope.tool}.`);
  if ('kind' in scope && !(RULE_KINDS as readonly string[]).includes(scope.kind)) throw new Error('Tic cannot write a rule for that.');
  if ('kind' in scope && scope.kind === 'buy' && effect === 'allow') throw new Error('Tic asks before every purchase.');
  return updateState(ticId, (state) => {
    const rules = state.policy ?? [];
    const same = rules.find((rule) => JSON.stringify(rule.scope) === JSON.stringify(scope));
    if (same) same.effect = effect;
    else {
      if (rules.length >= POLICY_MAX) throw new Error(`Keep to ${POLICY_MAX} rules. Remove one first.`);
      rules.push({ id: newId('r'), scope, effect, createdAt: Date.now() });
    }
    state.policy = rules;
  });
}

/**
 * A good or bad mark on one of Tic's replies. A mark on a morning brief also sets the reason the next brief is given (bad
 * with words), or removes it (anything else).
 */
export async function rateTic(ticId: string, entryId: string, rating: 'good' | 'bad' | null, reason?: string): Promise<RateResult> {
  const result = await rateReply(ticId, entryId, rating, reason);
  if (!result.ok) return result;
  const found = (await readThread(ticId)).find((entry) => entry.id === entryId);
  if (found?.digest === 'brief') {
    const given = found.feedback?.rating === 'bad' ? (found.feedback.reason ?? null) : null;
    await setBriefPreference(ticId, found.id, given, found.private === true);
  }
  return result;
}

export const removePolicy = (ticId: string, id: string) => updateState(ticId, (state) => { state.policy = (state.policy ?? []).filter((rule) => rule.id !== id); });

/** Tic's tokens today against its daily limit, and the last seven days by part of Tic. Counted from the same record as the limit. */
export async function ticUsage(ticId: string, now = new Date()): Promise<TicUsage> {
  const [settings, routines] = await Promise.all([readSettings(ticId), listRoutines(ticId)]);
  const project = { project: TIC_USAGE_PROJECT };
  const day = usageTokensByTag({ days: 1, ...project });
  const week = usageTokensByTag({ days: 7, ...project });
  const usedToday = day.reduce((sum, row) => sum + row.tokens, 0);
  const lines = usageLines(week, routines);
  return {
    day: localDay(now.getTime()),
    usedToday,
    limit: settings.dailyTokens ?? null,
    reading: limitState(usedToday, settings.dailyTokens),
    resetsAt: nextMidnight(now),
    week: lines,
    weekTotal: lines.reduce((sum, line) => sum + line.tokens, 0),
  };
}

export interface TicView {
  tics: TicProfile[];
  /** Every agent on the person's Tics: its plain summary, schedule, agreement and what it did. */
  agents: AgentCard[];
  /** The tool servers the person has connected, app-wide. */
  connections: ConnectionView[];
  tic: TicProfile;
  entries: ViewEntry[];
  /** The person's saved how-tos, oldest first. */
  skills: Skill[];
  /** "Show Tic how": what is being watched, or the steps waiting to be checked. Null when there is nothing. */
  recording: RecordingView | null;
  approvals: Approval[];
  /** Questions a tool server asks the person, waiting on the Tic screen (see serverQuestions.ts). */
  serverQuestions: ScreenQuestion[];
  tasks: TicState['tasks'];
  /** Long work for this conversation, newest first in the page: running, waiting, or ended with its result. */
  jobs: TicJobView[];
  memory: TicState['memory'];
  rules: TicState['rules'];
  routines: Routine[];
  /** Watches Codoptic checks on a timer, newest last. */
  watches: Watch[];
  watching: WatchingView;
  history: RoutineRun[];
  settings: TicSettings;
  busy: boolean;
  /** This conversation holds private data, so it is read by the model on this Mac. */
  private: boolean;
  /** What Tic did that changed something or left this Mac, newest first. */
  activity: AuditRow[];
  /** The reply being written now, and the tool steps of this turn; null when Tic is not busy. Words are as written so far. */
  live: LiveSnapshot | null;
  /** Finished runs, newest first, with their steps by name and outcome. At most RECENT_RUNS. */
  recent: RunRecord[];
  /** Messages waiting for the turn to end, oldest first. */
  queued: Queued[];
  /** Past conversations, newest first, at most 30. */
  conversations: PastConversation[];
  /** Where a routine's result can go: the app, and each outside channel that is set up. 'all' is offered only with one of those. */
  channels: RoutineChannel[];
  /** Tokens used today against the daily limit, and the week by part of Tic. */
  usage: TicUsage;
  /** The conversation on screen is a private chat. */
  incognito: boolean;
  /** The person's own rules, oldest first. */
  policy: PolicyRule[];
  /** The last change to memory that can still be taken back, with the time left. Null when none can. */
  memoryUndo: { token: string; label: string; expiresIn: number } | null;
  /** Tool names a rule can be written for. */
  toolNames: string[];
  /** The reasons given for thumbs-down on morning briefs, passed to the next brief until cleared. */
  briefPreferences: BriefPreference[];
}

/** The routine channels this Tic can use right now. */
export async function routineChannelsOf(settings: TicSettings): Promise<RoutineChannel[]> {
  const outside: RoutineChannel[] = [];
  if ((await readRemote().catch(() => null))?.phones.length) outside.push('phone');
  if (settings.telegram?.on) outside.push('telegram');
  if (settings.slack?.on && settings.slack.userId) outside.push('slack');
  if (settings.whatsapp?.on) outside.push('whatsapp');
  if (settings.email?.on) outside.push('email');
  return outside.length ? ['all', 'app', ...outside] : ['app'];
}

export async function ticView(wanted?: string): Promise<TicView> {
  const first = await firstTic();
  const tics = await listTics();
  const tic = tics.find((item) => item.id === wanted) ?? first;
  await lapseAndTell(tic.id, Date.now(), { onLapsed: pushLapsed });
  const [thread, state, routines, history, settings, watches, preferences, skills] = await Promise.all([readThread(tic.id), readState(tic.id), listRoutines(tic.id), readRoutineHistory(tic.id, 30), readSettings(tic.id), listWatches(tic.id), briefPreferences(tic.id), listSkills(tic.id)]);
  const groups = conversationGroups(thread);
  const current = groups.at(-1) ?? [];
  return {
    tics: tics.filter(isVisibleTic), agents: await allAgentCards(knownToolNames()), connections: await listConnections(), tic, settings, routines, watches, watching: await watchingView(tic.id, Date.now()), history, busy: busy(tic.id), live: liveOf(tic.id), recent: recentRunsOf(tic.id), private: factsOf(segment(thread)).private,
    incognito: factsOf(segment(thread)).incognito, policy: state.policy ?? [], toolNames: knownToolNames(), briefPreferences: preferences, memoryUndo: currentUndo(tic.id),
    activity: (await readAudit(tic.id, 50)).slice().reverse(),
    // Tool results stay on the Mac's disk; the screen gets what was said and what is waiting. Only the current conversation
    // is shown here; earlier ones are listed and read on their own.
    entries: withSaveMarks(current).slice(-200),
    skills,
    recording: recordingOf(tic.id),
    conversations: pastConversations(thread),
    channels: await routineChannelsOf(settings),
    queued: state.queue ?? [],
    approvals: state.approvals.filter((item) => item.status === 'waiting'), serverQuestions: screenQuestions(tic.id), tasks: state.tasks, jobs: await jobViews(tic.id), memory: state.memory, rules: state.rules,
    usage: await ticUsage(tic.id),
  };
}

/**
 * The person's memories and the current conversation as a Markdown file. Secrets are redacted before anything is written,
 * and a private chat is left out. Nothing from the settings is read: no tokens, accounts or passwords are in the file.
 */
export async function ticExport(wanted?: string, now = new Date()): Promise<{ fileName: string; markdown: string }> {
  const first = await firstTic();
  const tic = (await listTics()).find((item) => item.id === wanted) ?? first;
  const [thread, state] = await Promise.all([readThread(tic.id), readState(tic.id)]);
  const current = conversationGroups(thread).at(-1) ?? [];
  const privateChat = factsOf(segment(thread)).incognito;
  const clean = redactSecretsDeep({ memory: state.memory, entries: privateChat ? [] : visibleEntries(current) }) as { memory: MemoryItem[]; entries: Entry[] };
  return {
    fileName: exportFileName(tic.name, now),
    markdown: exportMarkdown({ name: tic.name, exportedAt: now, memory: clean.memory, entries: clean.entries, privateChat }),
  };
}

/** A reply drafted into a how-to for the person to check. Nothing is kept until they tap Keep. */
export const draftHowTo = async (ticId: string, entryId: string, signal?: AbortSignal) => draftSkill(ticId, entryId, modelFor(await readSettings(ticId)), signal);
/** The steps the person checked, drafted into a how-to; the model is the one this Tic's settings choose. */
export const draftRecordedHowTo = async (ticId: string, lines: unknown, signal?: AbortSignal) => draftFromRecording(ticId, lines, modelFor(await readSettings(ticId)), signal);

/**
 * One earlier conversation, read only, by the id the list gave. `gone` when this Tic has no such conversation: it was
 * removed, it belongs to another Tic, or it is a private chat, which can not be opened from history.
 */
export async function ticConversation(wanted: string | undefined, conversationId: string): Promise<{ entries: Entry[] } | { gone: true }> {
  const first = await firstTic();
  const tic = (await listTics()).find((item) => item.id === wanted) ?? first;
  const entries = conversationEntries(await readThread(tic.id), conversationId);
  return entries ? { entries } : { gone: true };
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

export const forgetMemory = (ticId: string, id: string) => updateState(ticId, (state) => {
  const item = state.memory.find((entry) => entry.id === id);
  state.memory = state.memory.filter((entry) => entry.id !== id);
  if (item) offerUndo(ticId, { kind: 'forgotten', item: { ...item } }, `Forgot “${item.text}”`);
});
export const editMemory = (ticId: string, id: string, words: string) => updateState(ticId, (state) => {
  const item = state.memory.find((entry) => entry.id === id);
  if (item && words.trim()) {
    const before = { ...item };
    item.text = words.trim().slice(0, 2_000);
    item.origin = 'you';
    offerUndo(ticId, { kind: 'edited', id, text: item.text, before }, `Changed to “${item.text}”`);
  }
});
/** The person has read a remembered item and says it is right: from now on it goes into the prompt. */
export const confirmMemory = (ticId: string, id: string) => updateState(ticId, (state) => {
  const item = state.memory.find((entry) => entry.id === id);
  if (item) item.origin = 'you';
});
/** Puts a replaced fact back in use. The fact that took its place becomes the history, so the two never both count. */
export const restoreMemory = (ticId: string, id: string) => updateState(ticId, (state) => {
  const item = state.memory.find((entry) => entry.id === id);
  if (!item?.replacedBy) return;
  const newer = state.memory.find((entry) => entry.id === item.replacedBy);
  delete item.replacedBy;
  if (newer) newer.replacedBy = item.id;
});
export const removeRule = (ticId: string, tool: string, target: string) => updateState(ticId, (state) => { state.rules = state.rules.filter((rule) => rule.tool !== tool || rule.target !== target); });
/** Only the person marks a task done. */
export const finishTask = (ticId: string, id: string, done: boolean) => updateState(ticId, (state) => {
  const task = state.tasks.find((item) => item.id === id);
  if (task) { task.status = done ? 'done' : 'open'; task.updatedAt = Date.now(); }
});
export const removeTask = (ticId: string, id: string) => updateState(ticId, (state) => { state.tasks = state.tasks.filter((item) => item.id !== id); });

/** Added to every check-in's instruction: delivery is by tool call, so no words of a reply have to be read for meaning. */
const CHECKIN_ENDING = 'Your reply text is not sent to anyone. To tell the person something, call checkin_report with it. If nothing needs them, call nothing_to_report.';
const CHECKIN_AGAIN = 'Nothing was sent. Call checkin_report with the message, or nothing_to_report.';

/** What a check-in asked to have passed to the person since it started, and whether it said how it ended at all. */
async function checkinSaid(ticId: string, since: number): Promise<{ message: string; ended: boolean }> {
  const calls = (await readThread(ticId)).filter((entry) => entry.at >= since).flatMap((entry) => entry.toolCalls ?? []);
  const message = calls.filter((call) => call.name === 'checkin_report').map((call) => String(call.input.message ?? '').trim()).filter(Boolean).join('\n');
  return { message, ended: Boolean(message) || calls.some((call) => call.name === 'nothing_to_report') };
}

/**
 * Ends a check-in. It reaches the person only with what it passed to checkin_report, or to say something waits for their yes.
 * A model that used neither tool is asked once more; after that its words are kept in the chat but pushed nowhere.
 */
async function finishCheckin(ticId: string, routine: Routine, reply: Entry, started: number): Promise<{ outcome: RoutineRun['outcome']; note?: string }> {
  const flags = { ...(reply.private ? { private: true } : {}), ...(reply.untrusted ? { untrusted: true } : {}) };
  let said = await checkinSaid(ticId, started);
  if (!said.ended) {
    await inBackground(() => asUsageRun(USAGE_TAG.checkin, () => ask(ticId, CHECKIN_AGAIN, 'checkin', flags)));
    said = await checkinSaid(ticId, started);
  }
  const waiting = (await readState(ticId)).approvals.some((item) => item.status === 'waiting' && item.createdAt >= started);
  const message = said.message || (waiting ? 'Something is waiting for your yes.' : '');
  if (!message) {
    if (!said.ended && reply.text.trim()) await appendEntry(ticId, { role: 'tic', text: reply.text, via: 'checkin', ...flags });
    return { outcome: 'nothing' };
  }
  await appendEntry(ticId, { role: 'tic', text: message, via: 'checkin', ...flags });
  const note = await deliver(ticId, routine.title, message, 'checkin', routine.channel);
  return { outcome: 'ran', ...(note ? { note } : {}) };
}

/**
 * One background turn (brief, check-in or routine), with its model call on the background route. When the model failed
 * and the failed attempt changed nothing and sent nothing out, it gets one more try after a short wait. Anything it
 * already did is not repeated.
 */
async function backgroundTurn(ticId: string, routine: Pick<Routine, 'id' | 'kind' | 'instruction'> & { private?: boolean }, facts: BriefFacts | null, report: { outcome?: RunOutcome }, signal?: AbortSignal): Promise<Entry | null> {
  const started = Date.now();
  const base = facts ? `${routine.instruction}\n\n${facts.text}` : routine.kind === 'checkin' ? `${routine.instruction}\n\n${CHECKIN_ENDING}` : routine.instruction;
  // Only the agent's own runs get the time, its how-tos and what it already handled. Any other routine keeps its own words.
  const agent = (await listTics()).find((item) => item.id === ticId)?.agent;
  const words = agent && isAgentRun(ticId, agent) ? await withSkills(ticId, await withHandled(ticId, base)) : base;
  // A brief gets the person's preferences from its own list for this run only: they are not written into the thread.
  const preferences = routine.kind === 'brief' ? await briefPreferences(ticId) : [];
  const flags = { private: routine.private || facts?.private || preferences.some((item) => item.private), ...(facts?.untrusted ? { untrusted: true } : {}) };
  const tag = routine.kind === 'brief' ? USAGE_TAG.brief : routine.kind === 'checkin' ? USAGE_TAG.checkin : routineTag(routine.id);
  const once = () => inBackground(() => asUsageRun(tag, () => ask(ticId, words, routine.kind === 'checkin' ? 'checkin' : routine.id.startsWith('goal_') ? 'goal' : 'routine', flags, { preferences: preferences.map((item) => item.text), report, signal })));
  const reply = await once();
  if (reply) return reply;
  const modelFailed = (await readThread(ticId)).some((entry) => entry.at >= started && entry.role === 'note' && entry.failed === true);
  const changed = (await readAudit(ticId, 200)).some((row) => row.at >= started);
  if (!modelFailed || changed) return null;
  if (RETRY_WAIT.ms > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_WAIT.ms));
  return once();
}

/** The brief's facts from the calendars and mail this Tic has connected. Nothing connected: no facts, and the brief is as before. */
async function gatherBrief(ticId: string, routine: Routine): Promise<BriefFacts | null> {
  const settings = await readSettings(ticId);
  const tools = [...appleTools(settings.apple?.on === true), ...googleTools(settings.google?.on === true, {}, settings.google?.apps)];
  return briefFacts(tools, { ticId, via: 'routine', private: routine.private }).catch(() => null);
}

/**
 * The research digest: a run given only the read tools and the person's typed topics. Its digest is kept in the thread as
 * outside words (the pages it read were other people's), and sent where the routine's channel points.
 */
async function runResearchDigest(ticId: string, routine: Routine): Promise<{ outcome: RoutineRun['outcome']; note?: string }> {
  const settings = await readSettings(ticId);
  if (!settings.research) return { outcome: 'skipped', note: 'Research is off.' };
  const kit = createResearchKit();
  const result = await inBackground(() => runResearch({ topics: settings.research!.topics, model: modelFor(settings), kit }));
  if (!result.ok) return { outcome: 'failed', note: result.note };
  await appendEntry(ticId, { role: 'tic', text: result.text, via: 'routine', untrusted: true, digest: 'research' });
  const note = await deliver(ticId, routine.title, result.text, 'routine', routine.channel);
  return { outcome: 'ran', ...(note ? { note } : {}) };
}

/**
 * "Keep working until ...": Tic's own turns towards the person's finish line (goal.ts), each one saved before and after. The
 * conversation's own facts decide whether it is private: then the local model checks it, and with none ready it does not start.
 * A goal that was cut off by a restart resumes from its last finished turn by itself.
 */
export async function startGoal(ticId: string, condition: string, options: { resume?: GoalState; channel?: ReplyTo; thread?: string; reuseId?: string } = {}): Promise<{ started: Job } | { refused: string }> {
  const isPrivate = factsOf(segment(await readThread(ticId))).private === true;
  const budgets = goalBudgetsOf(condition);
  const started = await startJob(ticId, {
    name: goalName(condition),
    kind: 'goal',
    request: condition,
    safe: false,
    local: isPrivate,
    // A goal started again (restart, Continue, extend) keeps its one row in the job list.
    ...(options.reuseId ? { reuseId: options.reuseId } : {}),
    ...(options.channel ? { channel: options.channel } : {}),
    ...(options.thread ? { thread: options.thread } : {}),
    run: async (run) => {
      // A resumed goal goes on from its saved turn count, so its progress and its budget agree with the saved state.
      let turnNo = nextTurnNumber(options.resume) - 1;
      const first: GoalState = options.resume ? resumeGoalState(options.resume) : { condition, turns: 0, startedAt: Date.now(), ...budgets };
      const state = await runGoal(first, {
        now: () => Date.now(),
        sleep: (ms, signal) => new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms);
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        }),
        turn: async (prompt, signal) => {
          turnNo += 1;
          // The progress line says what is really there: the count in the folder, from the files, not a turn number.
          const before = await progressOf(condition, ticFilesFolder()).catch(() => null);
          await run.progress(before ? `${before.done} of ${before.total} ${before.noun} written. Working on the next.` : `Working on step ${turnNo}.`);
          const since = Date.now();
          // The turn's privacy is not fixed at the start: the conversation's own facts decide each model call, as in chat.
          // One turn can write a hundred files, so the line follows the folder while the turn runs, not only when it ends.
          const stopCounting = followCount(() => progressOf(condition, ticFilesFolder()), (now) => run.progress(`${now.done} of ${now.total} ${now.noun} written. Working on the next.`), before?.done);
          const reply = await backgroundTurn(ticId, { id: `goal_${run.id}`, kind: 'routine', instruction: prompt, private: false }, null, {}, signal).finally(stopCounting);
          if (!reply) return null;
          // What the tools returned this turn is the evidence the check needs; a bare claim is not enough to say met.
          const evidence = (await readThread(ticId)).filter((entry) => entry.at >= since && entry.toolName).map((entry) => entry.text).join('\n');
          const after = await progressOf(condition, ticFilesFolder()).catch(() => null);
          if (after) await run.progress(`${after.done} of ${after.total} ${after.noun} written.`);
          const card = (await readState(ticId)).approvals.find((item) => item.status === 'waiting' && item.createdAt >= since);
          return { text: reply.text, evidence, ask: parseDecision(reply.text), ...(card ? { card: { id: card.id, preview: card.preview } } : {}), private: reply.private === true, ...(after ? { counts: after } : {}) };
        },
        // The check picks its model when it runs, from the conversation as it is then: once private, never a cloud model. The main
        // model checks and the fast one is its backup, so a fast model that is missing never holds up a finished goal.
        judge: async (input, signal) => {
          const privateNow = input.private === true || factsOf(segment(await readThread(ticId))).private === true;
          const choice = await goalSession({ private: privateNow, local: goalLocal, cloud: async () => cloudSession(false) });
          if ('refused' in choice) throw new NoLocalModel();
          return judgeGoal(choice.session, { condition: input.condition, request: input.condition, summary: input.summary, filesChanged: [], messages: [], evidence: input.evidence, checklist: input.checklist }, signal);
        },
        // The files the finish line names are read by code at each check: a claim they contradict is never met.
        facts: () => checkFacts(condition, ticFilesFolder(), async () => (await readThread(ticId)).flatMap((entry) => (entry.toolName && !entry.failed ? [{ tool: entry.toolName, text: entry.text }] : []))),
        waitForAnswer: (signal) => waitForGoalAnswer(ticId, signal),
        waitForCard: (id, signal, restarted) => cardSettled(ticId, id, signal, restarted),
        waiting: (question) => run.waiting(question),
        decided: (line) => run.progress(line),
        resumed: () => run.resumed(),
        save: async (goal: GoalState) => {
          await saveGoal(ticId, run.id, goal);
          if (goal.waitingUntil) await run.progress(`Waiting for the model to be free. Tic tries again at ${new Date(goal.waitingUntil).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' })}.`);
        },
        maxTurns: DEFAULT_GOAL_TURNS,
        maxMs: DEFAULT_GOAL_HOURS * 60 * 60_000,
      }, run.signal);
      return { state: state.ended === 'met' ? 'done' : 'failed', summary: goalOutcomeWords(state) };
    },
  });
  return { started };
}

/** Waits until a card is answered, has run, or lapses. Read from the saved state, so an answer from any chat app or a restart counts. */
async function cardSettled(ticId: string, id: string, signal: AbortSignal, restarted: boolean): Promise<CardEnd | null> {
  let first = restarted;
  while (!signal.aborted) {
    await lapseApprovals(ticId);
    const card = (await readState(ticId)).approvals.find((item) => item.id === id);
    if (!card) return 'lapsed';
    // "approved" is a yes whose action is still running: its end follows, unless the restart cut the action off.
    if (card.status === 'approved' && first) return 'unknown';
    first = false;
    if (card.status !== 'waiting' && card.status !== 'approved') return card.status;
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, 2_000);
      signal.addEventListener('abort', done, { once: true });
    });
  }
  return null;
}

/** The model on this Mac for a check: the one the chat would start, if it is not running yet. Null when none can be started. */
async function goalLocal(): Promise<ProviderSession | null> {
  const running = await localSession();
  if (running) return running;
  return (await ensureLocalModel()) ? await localSession() : null;
}

/** "extend": a goal that stopped at its limit carries on from where it stopped, with the budget grown. */
async function extendLatestGoal(ticId: string): Promise<string | null> {
  const job = (await listJobs(ticId)).filter((item) => item.kind === 'goal' && item.goal?.ended === 'out_of_time' && item.request).at(-1);
  if (!job?.goal) return null;
  const result = await startGoal(ticId, job.request!, { resume: extendGoal(job.goal), reuseId: job.id, ...(job.channel ? { channel: job.channel } : {}), ...(job.thread ? { thread: job.thread } : {}) });
  return 'refused' in result ? result.refused : `Carrying on with “${job.request}”, with the limit extended.`;
}

/** Every run is one occurrence: its due time (or the start time, for a run started by hand). Sends are kept per occurrence. */
export const runRoutine: RunRoutine = (ticId, routine) => inOccurrence(routine.occurrence ?? Date.now(), () => runRoutineBody(ticId, routine), routine.id);

async function runRoutineBody(ticId: string, routine: Routine): Promise<{ outcome: RoutineRun['outcome']; note?: string }> {
  if ((await readSettings(ticId)).paused) return { outcome: 'skipped', note: 'Paused by you.' };
  if (routine.kind === 'research') return runResearchDigest(ticId, routine);
  if (routine.kind === 'reminder') {
    // A reminder that runs well after its time says so, so it is not taken as on time.
    const late = routine.occurrence !== undefined && Date.now() - routine.occurrence > ON_TIME_MS ? ` (was due ${clockOf(routine.occurrence)})` : '';
    await appendEntry(ticId, { role: 'tic', text: `Reminder: ${routine.instruction}${late}`, via: 'routine', ...(routine.private ? { private: true } : {}) });
    const note = await deliver(ticId, 'Reminder', `${routine.instruction}${late}`, 'reminder', routine.channel);
    return { outcome: 'ran', ...(note ? { note } : {}) };
  }
  const notice: Notice = routine.kind === 'brief' ? 'brief' : routine.kind === 'checkin' ? 'checkin' : 'routine';
  const started = Date.now();
  const facts = routine.kind === 'brief' ? await gatherBrief(ticId, routine) : null;
  stoodAside.delete(ticId);
  const report: { outcome?: RunOutcome } = {};
  limitHit.delete(ticId);
  const reply = await backgroundTurn(ticId, routine, facts, report);
  // The limit stopped this run part way: it did not finish, so it is held and the person is told, not sent as the brief.
  if (limitHit.delete(ticId)) {
    await notify(ticId, `${routine.title} is held`, 'Today’s token limit was reached before it finished. Run it again from Routines after midnight.', 'routine');
    return { outcome: 'held', note: 'Today’s token limit was reached before it finished.' };
  }
  if (!reply && routine.kind === 'checkin' && stoodAside.delete(ticId)) return { outcome: 'skipped', note: 'You wrote to Tic, so this check-in stood aside.' };
  // Stopping, changing direction or pausing is the person's choice, not a failure: it is skipped and leaves the streak alone.
  if (!reply && report.outcome === 'stopped') return { outcome: 'skipped', note: 'Stopped by you.' };
  if (!reply && report.outcome === 'redirected') return { outcome: 'skipped', note: 'You changed direction, so this run stood aside.' };
  if (!reply && (await readSettings(ticId)).paused) return { outcome: 'skipped', note: 'Paused by you.' };
  if (!reply) return { outcome: 'failed', note: 'Tic could not finish it.' };
  // Marked so a thumbs-down on it can set the reason for the next brief.
  if (routine.kind === 'brief') await setEntryDigest(ticId, reply.id, 'brief');
  if (routine.kind === 'checkin') return finishCheckin(ticId, routine, reply, started);
  // Saying there is nothing is a tool call, so no words have to be matched.
  if ((await readThread(ticId)).some((entry) => entry.at >= started && entry.toolName === 'nothing_to_report')) return { outcome: 'nothing' };
  const note = await deliver(ticId, routine.title, reply.text, notice, routine.channel);
  return { outcome: 'ran', ...(note ? { note } : {}) };
};

/**
 * Sends what Tic says unprompted to where the routine's channel points. 'all' (the default) is what it always did: the
 * phones and every chat channel set up. Any other choice sends to that one place only. The notify switches and quiet
 * hours still apply. Returns a note when the result could not reach that place, so it stayed in the app.
 */
async function deliver(ticId: string, title: string, message: string, notice: Notice, channel: RoutineChannel = 'all'): Promise<string | undefined> {
  if (channel === 'all') {
    await notify(ticId, title, message, notice);
    const notes = await toChannels(ticId, title, message, notice);
    return notes.length ? notes.join(' ') : undefined;
  }
  if (channel === 'app') return undefined;
  const settings = await readSettings(ticId);
  if (!allowedBy(settings, notice)) return undefined;
  if (notice !== 'reminder' && inQuietHours(settings.quiet)) return 'Quiet hours, so it waited in the app.';
  if (channel === 'phone') {
    const sent = await pushToPhones({ title, body: message.slice(0, 160), path: '/phone?tab=tic', tag: `tic-${ticId}-${notice}` }, phoneKind(notice)).catch(() => 0);
    return sent ? undefined : 'No phone is paired, so it stayed in the app.';
  }
  if (channel === 'telegram') {
    if (!settings.telegram?.on) return 'Telegram is not set up, so it stayed in the app.';
    const sent = await (await import('./channels/telegram')).sendToOwner(ticId, `${title}\n\n${message}`).catch(() => false);
    return sent ? undefined : 'Telegram did not take it, so it stayed in the app.';
  }
  if (channel === 'slack') {
    if (!settings.slack?.on || !settings.slack.userId) return 'Slack is not set up, so it stayed in the app.';
    const sent = await (await import('./channels/slack')).sendSlackToOwner(ticId, `${title}\n\n${message}`).catch(() => false);
    return sent ? undefined : 'Slack did not take it, so it stayed in the app.';
  }
  if (channel === 'whatsapp') {
    if (!settings.whatsapp?.on) return 'WhatsApp is not set up, so it stayed in the app.';
    const sent = await (await import('./channels/whatsapp')).sendWhatsAppToOwner(ticId, `${title}\n\n${message}`).catch(() => false);
    return sent ? undefined : 'WhatsApp did not take it, so it stayed in the app.';
  }
  if (!settings.email?.on) return 'Email is not set up, so it stayed in the app.';
  const sent = await (await import('./channels/email')).sendEmailToOwner(ticId, title, message).catch(() => false);
  return sent ? undefined : 'Email did not take it, so it stayed in the app.';
}

/** Tells the person, once, that a routine was turned off by its failures, with the reason in plain words. */
async function alertStreak(ticId: string, routine: Routine, reason: string): Promise<void> {
  const title = `${routine.title} is off`;
  const body = `Failed ${FAILURE_LIMIT} times in a row and was turned off. Last reason: ${reason}`;
  await notify(ticId, title, body, 'routine');
  await toChannels(ticId, title, body, 'routine');
  // An agent's schedule that failed three times in a row also pauses the agent, and keeps the reason.
  await pauseAgentForFailures(ticId, routine.id, reason).catch(() => undefined);
}
setStreakAlert(alertStreak);

/** The clock time of a due slot, as the person reads it. */
const clockOf = (at: number): string => {
  const when = new Date(at);
  return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
};

/** Each scheduler pass: what was held for the morning goes out once quiet hours end. */
export async function morningTick(ticId: string, now: number): Promise<void> {
  const settings = await readSettings(ticId).catch(() => null);
  if (!settings) return;
  await sendMorning(ticId, now, inQuietHours(settings.quiet, new Date(now)), morningDelivery(ticId));
}

/** How the morning reaches the person: the routine's channel, else the phones, else a chat channel that is set up, and always the chat note. */
function morningDelivery(ticId: string): MorningDelivery {
  return {
    routine: (line) => deliver(ticId, line.title, line.body, 'routine', line.routineChannel).then((note) => note === undefined, () => false),
    phoneState: (line) => phoneState(line.kind),
    phone: (line, text) => pushToPhones({ title: line.title, body: text.slice(0, 600), path: '/phone?tab=tic', tag: line.tag }, line.kind).then((sent) => sent > 0, () => false),
    channels: async (_line, text, exclude) => {
      for (const channel of ['telegram', 'slack', 'whatsapp', 'email'] as const) {
        if (exclude.includes(channel)) continue;
        if (await sendOwnerOf(ticId, channel, text).catch(() => false)) return true;
      }
      return false;
    },
    inApp: (_lines, text) => appendEntry(ticId, { role: 'note', text }).then(() => undefined),
  };
}

setRoutineHooks({
  tick: morningTick,
  // A slot the Mac slept through is said once, with its due time and how to run it now.
  // Several slots missed in one pass are one push, so the person is not woken once per routine.
  missed: (ticId, items) => {
    const [first] = items;
    if (!first) return Promise.resolve();
    const routineChannel = items.length === 1 ? first.channel : undefined;
    const title = items.length === 1 ? `${first.title} did not run` : `${items.length} routines did not run`;
    // Each item carries its own real reason (asleep, or skipped for the token limit), so the words are never the wrong ones.
    const body = items.length === 1
      ? `It was due ${clockOf(first.due)}. ${first.note}`
      : items.map((item) => `${item.title} (due ${clockOf(item.due)}): ${item.note}`).join(' ');
    return notify(ticId, title, body, 'routine', { hold: true, alertKind: 'done', ...(routineChannel ? { routineChannel } : {}) });
  },
  // Today's token limit is reached, so a routine waits for the count to reset, as it does for quiet hours.
  limited: async (ticId) => {
    const { dailyTokens } = await readSettings(ticId);
    return dailyTokens !== undefined && ticTokensToday() >= dailyTokens;
  },
});

// A chat channel that stops for good is told through the phone, once (channels/outage.ts).
setOutageAlert(({ ticId, channel, title, body }) => notify(ticId, title, body, 'routine', { channel, alertKind: 'stuck' }));

/**
 * A watch matched: Tic is woken once with the matched words marked as other people's (and private for mail). If no model
 * can answer, the phone still gets a line.
 */
async function wakeWatch(ticId: string, notice: WatchNotice): Promise<void> {
  const reply = await inBackground(() => asUsageRun(USAGE_TAG.watch, () => ask(ticId, notice.text, 'routine', { private: notice.private, untrusted: true })));
  const body = reply?.text || notice.summary;
  await notify(ticId, notice.title, body, 'routine');
  await toChannels(ticId, notice.title, body, 'routine');
}

/**
 * What Tic says unprompted also goes to the chat channels the person turned on, if its switch is on. Returns a note for each
 * channel that did not take it, in the same words a single named channel uses, so 'all' and one channel report alike.
 */
async function toChannels(ticId: string, title: string, message: string, notice: Notice): Promise<string[]> {
  const settings = await readSettings(ticId);
  if (!allowedBy(settings, notice)) return [];
  const anyChannel = settings.telegram?.on || (settings.slack?.on && settings.slack.userId) || settings.whatsapp?.on || settings.email?.on;
  if (anyChannel && notice !== 'reminder' && inQuietHours(settings.quiet)) return ['Quiet hours, so it waited in the app.'];
  const notes: string[] = [];
  // Loaded when used: each channel also calls back into this file.
  if (settings.telegram?.on) {
    const sent = await (await import('./channels/telegram')).sendToOwner(ticId, `${title}\n\n${message}`).catch(() => false);
    if (!sent) notes.push('Telegram did not take it, so it stayed in the app.');
  }
  if (settings.slack?.on && settings.slack.userId) {
    const sent = await (await import('./channels/slack')).sendSlackToOwner(ticId, `${title}\n\n${message}`).catch(() => false);
    if (!sent) notes.push('Slack did not take it, so it stayed in the app.');
  }
  if (settings.whatsapp?.on) {
    const sent = await (await import('./channels/whatsapp')).sendWhatsAppToOwner(ticId, `${title}\n\n${message}`).catch(() => false);
    if (!sent) notes.push('WhatsApp did not take it, so it stayed in the app.');
  }
  if (settings.email?.on) {
    const sent = await (await import('./channels/email')).sendEmailToOwner(ticId, title, message).catch(() => false);
    if (!sent) notes.push('Email did not take it, so it stayed in the app.');
  }
  return notes;
}

/** Once, when the server starts. */
/** Runs the queued messages again, for example after a restart. Each one's reply goes to the chat it came from. */
export function resumeQueue(ticId: string): Promise<void> {
  afterTurn(ticId);
  return Promise.resolve();
}

export async function startTic(): Promise<void> {
  const tic = await firstTic();
  await recoverHands().catch(() => undefined);
  // Jobs left running by the last process: a research report that finished takes its outcome; the rest are marked lost, with what
  // they had got to, and a Continue starts a safe one again (jobs.ts).
  const { liveResearch } = await import('./tools/work');
  const { researchOutcome, startResearchJob } = await import('./researchJob');
  const researchPort = { start: (question: string, options?: { local?: boolean }) => liveResearch.start(question, options), running: (id: string) => liveResearch.running(id), record: (id: string) => liveResearch.record(id), stop: (id: string) => liveResearch.stop?.(id) };
  // A private job restarts on the local model only: a restart never sends its question to a cloud model.
  // A goal the person stopped (or that was lost) continues from its saved state, one turn after the last that finished.
  registerRestart('goal', async (ticId, job) => {
    const result = await startGoal(ticId, job.request!, { resume: job.goal, reuseId: job.id, ...(job.channel ? { channel: job.channel } : {}), ...(job.thread ? { thread: job.thread } : {}) });
    if ('refused' in result) throw new Error(result.refused);
    return result.started;
  });
  registerRestart('research', (ticId, job) => startResearchJob(ticId, job.request ?? job.name, researchPort, { ...(job.channel ? { channel: job.channel } : {}), ...(job.thread ? { thread: job.thread } : {}), ...(job.local ? { local: true } : {}) }));
  // "Keep working until ..." from a chat is a private-words goal: it is checked on the local model only, so it never goes to a cloud model.
  setGoalStarter((ticId, condition) => startGoal(ticId, condition));
  setGoalExtender((ticId) => extendLatestGoal(ticId));
  await Promise.all((await listTics()).map((item) => recoverJobs(item.id, researchOutcome(researchPort)).catch(() => undefined)));
  // A comparison cut off by the restart is said once to its chat, with how many runs had finished; Continue runs the rest.
  registerRestart('compare', async (ticId, job) => {
    const settings = await readSettings(ticId);
    const { tools } = await deps(ticId);
    return compareRestart(agentDepsOf(settings, () => [...tools]))(ticId, job);
  });
  for (const item of await listTics()) await noticeRestartedComparisons(item.id).catch(() => undefined);
  // A goal cut off by the restart carries on by itself, from its last finished turn (goal.ts); it is not asked to be started again.
  for (const item of await listTics()) {
    for (const job of (await listJobs(item.id)).filter((candidate) => candidate.kind === 'goal' && candidate.state === 'lost' && candidate.goal && !candidate.goal.ended && candidate.request)) {
      void startGoal(item.id, job.request!, { resume: job.goal!, reuseId: job.id, ...(job.channel ? { channel: job.channel } : {}), ...(job.thread ? { thread: job.thread } : {}) }).catch(() => undefined);
    }
  }
  await syncBuiltInRoutines(tic.id);
  // A throwaway Tic a crash left behind is removed at start, before any run.
  await sweepTryRuns().catch(() => undefined);
  await startTicScheduler(runRoutine);
  startWatchScheduler(liveWatchDeps(wakeWatch));
  const settings = await readSettings(tic.id);
  if (settings.telegram?.on) (await import('./channels/telegram')).startTelegram(tic.id);
  else if (process.env.TIC_TELEGRAM_BOT_TOKEN) {
    // Never stops the start: a token Telegram refuses is simply not taken.
    await (await import('./channels/telegram')).adoptEnvToken(tic.id).catch(() => false);
  }
  if (settings.whatsapp?.on) (await import('./channels/whatsapp')).startWhatsApp(tic.id);
  if (settings.slack?.on) (await import('./channels/slack')).startSlack(tic.id);
  else if (process.env.TIC_SLACK_BOT_TOKEN) {
    // Never stops the start: tokens Slack refuses are simply not taken.
    const slack = await import('./channels/slack');
    if (await slack.adoptEnvSlack(tic.id).catch(() => false)) slack.startSlack(tic.id);
  }
  if (settings.email?.on) (await import('./channels/email')).startEmail(tic.id);
  else if (process.env.TIC_EMAIL_APP_PASSWORD) {
    const email = await import('./channels/email');
    // The reasons are plain sentences with no password in them.
    const taken = await email.adoptEnvEmail(tic.id).catch((error: unknown) => {
      console.warn(`[tic] The mailbox in the env file was not set up: ${error instanceof Error ? error.message : 'unknown error'}`);
      return false;
    });
    if (taken) email.startEmail(tic.id);
  }
  if (process.env.TIC_GOOGLE_CLIENT_ID) await (await import('./connectors/google')).adoptEnvGoogleClient().catch(() => false);
}
