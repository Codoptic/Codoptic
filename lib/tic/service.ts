/** What the screens and channels use: one place that puts Tic's model, tools and records together. */
import { ensureLocalModel, LOCAL_PORT } from './localServer';
import { appleTools } from './connectors/apple';
import { googleTools } from './connectors/google';
import { mcpTools } from './connectors/mcp';
import type { TicTool } from './tool';
import { readAudit } from './audit';
import { factsOf, segment } from './context';
import { cloudSession, localSession, NoLocalModel, ticModel } from './model';
import { answerApproval, lapseApprovals, runTic, type TicDeps } from './loop';
import { listRoutines, readRoutineHistory, routineTools, startTicScheduler, syncBuiltInRoutines, type RunRoutine } from './routines';
import { readSettings, saveSettings } from './settings';
import { appendEntry, firstTic, listTics, readState, readThread, updateState } from './store';
import { browserTools } from './tools/browser';
import { computerTools } from './tools/computer';
import { coreTools } from './tools/core';
import { workTools } from './tools/work';
import type { Approval, AuditRow, Entry, Routine, RoutineRun, TicProfile, TicSettings, TicState, Via } from './types';
import { pushToPhones } from '@/lib/remote/push';

const running = new Map<string, AbortController>();
export const busy = (ticId: string): boolean => running.has(ticId);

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

async function deps(ticId: string, onDelta?: (delta: string) => void): Promise<TicDeps> {
  const settings = await readSettings(ticId);
  return {
    tools: [...coreTools(), ...routineTools(), ...appleTools(settings.apple?.on === true), ...googleTools(settings.google?.on === true),
      ...workTools(), ...browserTools(), ...computerTools(settings.mac?.on === true), ...(await serverTools())],
    model: ticModel({
      local: async () => {
        const choice = { endpoint: settings.localEndpoint, model: settings.localModel };
        // A model already running is used as it is; otherwise the one installed here is started.
        const running = await localSession(choice);
        if (running) return (await ensureRunning(running.endpoint), running);
        return (await ensureLocalModel()) ? localSession(choice) : null;
      },
      cloud: cloudSession,
      onDelta,
    }),
    onWaiting: (id, approval) => void notify(id, 'Waiting for your yes', approval.preview),
  };
}

/** A line to the person's paired phones. The words stay short: the detail is read in the app. */
export async function notify(ticId: string, title: string, body: string): Promise<void> {
  await pushToPhones({ title, body: body.slice(0, 160), path: '/phone?tab=tic', tag: `tic-${ticId}` }).catch(() => 0);
}

async function guarded<T>(ticId: string, work: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const controller = running.get(ticId) ?? new AbortController();
  running.set(ticId, controller);
  try {
    return await work(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) {
      const why = error instanceof NoLocalModel ? error.message : `I couldn't finish that: ${error instanceof Error ? error.message : 'something went wrong'}`;
      await appendEntry(ticId, { role: 'note', text: why, failed: true });
    }
    return null;
  } finally {
    if (running.get(ticId) === controller) running.delete(ticId);
  }
}

/** Takes a message and answers it in the background. */
export async function say(ticId: string, message: string, via: Via): Promise<void> {
  const words = message.trim().slice(0, 20_000);
  if (!words) throw new Error('Say something first.');
  const prepared = await deps(ticId);
  void guarded(ticId, (signal) => runTic(ticId, { text: words, via }, prepared, signal));
}

/** A message answered before this returns: what channels send back. */
export async function ask(ticId: string, message: string, via: Via, facts: { private?: boolean; untrusted?: boolean } = {}): Promise<Entry | null> {
  const prepared = await deps(ticId);
  return guarded(ticId, (signal) => runTic(ticId, { text: message.slice(0, 20_000), via, ...facts }, prepared, signal));
}

export async function answer(ticId: string, approvalId: string, yes: boolean, remember: boolean, via: Via): Promise<{ ok: boolean; why?: string }> {
  const prepared = await deps(ticId);
  return new Promise((resolve) => {
    // The person hears at once whether their answer counted; what follows from it runs on.
    void guarded(ticId, async (signal) => {
      const done = answerApproval(ticId, approvalId, yes, { remember, via }, prepared, signal);
      void done.then((result) => resolve(result.ok ? { ok: true } : { ok: false, why: result.why }), (error: unknown) => resolve({ ok: false, why: error instanceof Error ? error.message : 'It could not be done.' }));
      await done;
    });
  });
}

export function stop(ticId: string): void {
  running.get(ticId)?.abort();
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
  history: RoutineRun[];
  settings: TicSettings;
  busy: boolean;
  /** This conversation holds private data, so it is read by the model on this Mac. */
  private: boolean;
  /** What Tic did that changed something or left this Mac, newest first. */
  activity: AuditRow[];
}

export async function ticView(wanted?: string): Promise<TicView> {
  const first = await firstTic();
  const tics = await listTics();
  const tic = tics.find((item) => item.id === wanted) ?? first;
  await lapseApprovals(tic.id);
  const [entries, state, routines, history, settings] = await Promise.all([readThread(tic.id), readState(tic.id), listRoutines(tic.id), readRoutineHistory(tic.id, 30), readSettings(tic.id)]);
  return {
    tics, tic, settings, routines, history, busy: busy(tic.id), private: factsOf(segment(entries)).private,
    activity: (await readAudit(tic.id, 50)).slice().reverse(),
    // Tool results stay on the Mac's disk; the screen gets what was said and what is waiting.
    // A step that only used a tool said nothing, and notes written for the model show their short form.
    entries: entries.filter((entry) => entry.role !== 'tool' && (entry.shown ?? entry.text).trim())
      .map((entry) => (entry.shown ? { ...entry, text: entry.shown } : entry)).slice(-200),
    approvals: state.approvals.filter((item) => item.status === 'waiting'), tasks: state.tasks, memory: state.memory, rules: state.rules,
  };
}

export async function changeSettings(ticId: string, change: Partial<TicSettings>): Promise<TicSettings> {
  const next = await saveSettings(ticId, change);
  await syncBuiltInRoutines(ticId);
  return next;
}

export const forgetMemory = (ticId: string, id: string) => updateState(ticId, (state) => { state.memory = state.memory.filter((item) => item.id !== id); });
export const editMemory = (ticId: string, id: string, words: string) => updateState(ticId, (state) => {
  const item = state.memory.find((entry) => entry.id === id);
  if (item && words.trim()) { item.text = words.trim().slice(0, 2_000); item.origin = 'you'; }
});
export const removeRule = (ticId: string, tool: string, target: string) => updateState(ticId, (state) => { state.rules = state.rules.filter((rule) => rule.tool !== tool || rule.target !== target); });
/** Only the person marks a task done. */
export const finishTask = (ticId: string, id: string, done: boolean) => updateState(ticId, (state) => {
  const task = state.tasks.find((item) => item.id === id);
  if (task) { task.status = done ? 'done' : 'open'; task.updatedAt = Date.now(); }
});
export const removeTask = (ticId: string, id: string) => updateState(ticId, (state) => { state.tasks = state.tasks.filter((item) => item.id !== id); });

export const runRoutine: RunRoutine = async (ticId, routine) => {
  if (routine.kind === 'reminder') {
    await appendEntry(ticId, { role: 'tic', text: `Reminder: ${routine.instruction}`, via: 'routine', ...(routine.private ? { private: true } : {}) });
    await notify(ticId, 'Reminder', routine.instruction);
    await toChannels(ticId, 'Reminder', routine.instruction);
    return { outcome: 'ran' };
  }
  const started = Date.now();
  const reply = await ask(ticId, routine.instruction, routine.kind === 'checkin' ? 'checkin' : 'routine', { private: routine.private });
  if (!reply) return { outcome: 'failed', note: 'Tic could not finish it.' };
  // Saying there is nothing is a tool call, so no words have to be matched.
  if ((await readThread(ticId)).some((entry) => entry.at >= started && entry.toolName === 'nothing_to_report')) return { outcome: 'nothing' };
  await notify(ticId, routine.title, reply.text);
  await toChannels(ticId, routine.title, reply.text);
  return { outcome: 'ran' };
};

/** What Tic says unprompted also goes to the chat channels the person turned on. */
async function toChannels(ticId: string, title: string, message: string): Promise<void> {
  const settings = await readSettings(ticId);
  // Loaded when used: each channel also calls back into this file.
  if (settings.telegram?.on) await (await import('./channels/telegram')).sendToOwner(ticId, `${title}\n\n${message}`).catch(() => false);
  if (settings.email?.on) await (await import('./channels/email')).sendEmailToOwner(ticId, title, message).catch(() => false);
}

/** Once, when the server starts. */
export async function startTic(): Promise<void> {
  const tic = await firstTic();
  await syncBuiltInRoutines(tic.id);
  await startTicScheduler(runRoutine);
  const settings = await readSettings(tic.id);
  if (settings.telegram?.on) (await import('./channels/telegram')).startTelegram(tic.id);
  if (settings.email?.on) (await import('./channels/email')).startEmail(tic.id);
}
