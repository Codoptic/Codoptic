import { readFileSync } from 'node:fs';
import { redactSecretText } from '@/lib/security/secrets';
import { backgroundJobsOfRun, getBackgroundJob, jobControllers, STOPPED_BY_PERSON } from './backgroundJobs';
import { getEventStore } from './eventStore';
import { helpersForRun, helperViewsFromEvents, type HelperNote, type HelperState, type HelperView } from './helperBoard';
import { todoBoardOfRun, todoFile } from './todoBoard';
import { helperWorkOf, readHelperWork, savedHelperWorkOf, stopHelperWork, type HelperStep } from './helperWork';
import { abortRun, getRunAbortSignal } from './runAbortRegistry';
import { folderOfRun, listRunRecords, readRunRecord, type RunIndexRecord } from './runIndex';
import { helperHome } from './helperRetain';
import { loadTeam, type MailState } from './team/teamStore';
import { teamCardOf, type TeamCard } from './team/teamCard';

/**
 * Everything one conversation has going beside its own reply, in one list: helpers, commands left running, and runs it started in
 * other conversations. The person opens one to see what it is doing, and stops one or all of them.
 */
export type TaskState = 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'lost';

export interface TaskRow {
  /** `helper:<run>/<id>`, `command:<job id>`, `run:<run id>` or `item:<run>/<todo id>`. */
  id: string;
  kind: 'helper' | 'command' | 'run' | 'item';
  title: string;
  /** Who does it: a helper's role, or the project a run works in. */
  by?: string;
  state: TaskState;
  /** What it waits for or how it ended, when that adds to the state. */
  note?: string;
  startedAt: number;
  endedAt?: number;
  files?: string[];
  canStop: boolean;
  /** Reads a note from the person at its next step. */
  canMessage?: boolean;
  /** The conversation a started run has, to open it. */
  sessionId?: string;
}

export interface TaskDetail {
  text?: string;
  steps?: HelperStep[];
  report?: string;
  /** A helper's messages with the team, sent to it or by it. Each is whole: nothing is clipped. */
  mail?: Array<{ from: string; to: string; text: string; state: MailState; sentAt: number }>;
}

const HELPER: Record<HelperState, { state: TaskState; note?: string }> = {
  running: { state: 'running' },
  done: { state: 'done' },
  failed: { state: 'failed' },
  stopped: { state: 'stopped' },
  timed_out: { state: 'failed', note: 'Ran out of time' },
  cut_off: { state: 'lost', note: 'Cut off by a restart' },
};
/** Finished rows sent to the page. The rest are in the run's own log. */
const FINISHED_SHOWN = 100;

/** A helper's latest note, as the task list words it: a quiet helper says so, a question or blocker says what it is. */
const NOTE_WORD: Record<HelperNote['kind'], string> = { question: 'Asks', blocker: 'Blocked', finding: 'Found', quiet: 'Quiet' };
function helperNoteText(helper: { quietMinutes?: number; note?: HelperNote; state: HelperState }): string | undefined {
  if (helper.state !== 'running') return undefined;
  if (helper.quietMinutes !== undefined) return `Quiet for ${helper.quietMinutes} min`;
  return helper.note ? `${NOTE_WORD[helper.note.kind]}: ${firstLine(helper.note.text, 160)}` : undefined;
}

const isLive = (runId: string) => getRunAbortSignal(runId)?.aborted === false;
const firstLine = (text: string, limit: number) => {
  const line = redactSecretText(text).trim().split('\n')[0] ?? '';
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
};

/** A reviewer's task is its whole brief, which opens by telling the model what it is. The row says what it does for the person. */
export function helperTitle(task: string, role?: string): string {
  if (task.startsWith('You are a fact-checker.')) {
    const file = /(?:the text of|You check) (\S+?)(?: below|, below)/.exec(task)?.[1];
    return file ? `Check the facts in ${redactSecretText(file)}` : 'Check the facts';
  }
  // A fact-checker has the critic's role too, so it is named first.
  if (role === 'critic' || task.startsWith('You are a clean-context critic.')) return 'Review the change';
  return firstLine(task, 240);
}

/** Helpers of runs that have ended, read once from their log: it does not change any more and the list is asked for every few seconds. */
type PastHelper = ReturnType<typeof helperViewsFromEvents>[number];
const past = new Map<string, PastHelper[]>();
const PAST_RUNS = 12;
async function pastHelpers(runId: string): Promise<PastHelper[]> {
  const known = past.get(runId);
  if (known) return known;
  const views = helperViewsFromEvents(await getEventStore().list(runId, 0), true);
  if (!isLive(runId)) {
    past.set(runId, views);
    if (past.size > 200) past.delete(past.keys().next().value!);
  }
  return views;
}

async function helperRows(runId: string): Promise<TaskRow[]> {
  const controls = helpersForRun(runId);
  await controls?.ready?.();
  const tracked = controls ? controls.views() : await pastHelpers(runId);
  const background = new Set(tracked.map((view) => view.id));
  const liveOthers = helperWorkOf(runId).filter((entry) => !background.has(entry.id));
  const seen = new Set([...background, ...liveOthers.map((entry) => entry.id)]);
  const others = [...liveOthers, ...savedHelperWorkOf(runId).filter((entry) => !seen.has(entry.id))];
  return [...tracked, ...others].map((helper) => ({
    id: `helper:${runId}/${helper.id}`,
    kind: 'helper' as const,
    title: helperTitle(helper.task, helper.role),
    by: helper.role,
    ...HELPER[helper.state],
    ...(helperNoteText(helper) ? { note: helperNoteText(helper) } : {}),
    startedAt: helper.startedAt ?? 0,
    endedAt: helper.endedAt,
    files: helper.files,
    canStop: helper.state === 'running' && isLive(runId),
    canMessage: helper.state === 'running' && isLive(runId) && Boolean(controls) && tracked.some((view) => view.id === helper.id),
  }));
}

/**
 * The run's shared task list, for the items helpers take on: an item with an owner or a dependency. Open items nobody has
 * claimed are not listed; the main agent's own plan is shown in the chat.
 */
function itemRows(runId: string): TaskRow[] {
  const board = todoBoardOfRun(runId);
  if (!board) return [];
  return board.list().filter((item) => item.owner || item.dependsOn?.length).map((item): TaskRow => {
    const waiting = board.waitingOn(item);
    const state: TaskState = item.done ? 'done' : item.owner ? 'running' : 'waiting';
    const note = item.done ? undefined : waiting.length ? `Waits for ${waiting.join(', ')}` : item.owner ? undefined : 'Open, not claimed';
    return {
      id: `item:${runId}/${item.id}`,
      kind: 'item',
      title: firstLine(item.text, 240),
      by: item.owner ? `helper ${item.owner}` : undefined,
      state,
      ...(note ? { note } : {}),
      startedAt: item.updatedAt,
      canStop: false,
    };
  });
}

function commandRows(runId: string): TaskRow[] {
  return backgroundJobsOfRun(runId).map((job) => ({
    id: `command:${job.jobId}`,
    kind: 'command' as const,
    title: firstLine(job.command, 240),
    state: !job.done ? 'running' : job.lost ? 'lost' : job.stopped ? 'stopped' : job.exitCode ? 'failed' : 'done',
    ...(job.lost ? { note: 'Lost in a restart' } : job.done && job.exitCode && !job.stopped ? { note: `Exit code ${job.exitCode}` } : {}),
    startedAt: job.startedAt,
    endedAt: job.finishedAt,
    canStop: !job.done && jobControllers.has(job.jobId),
  }));
}

const RUN_STATE: Partial<Record<RunIndexRecord['state'], TaskState>> = { done: 'done', failed: 'failed', stopped: 'stopped', interrupted: 'lost' };
const startedRow = (run: RunIndexRecord): TaskRow => ({
  id: run.runId,
  kind: 'run',
  title: run.title,
  by: run.projectName,
  state: RUN_STATE[run.state] ?? 'running',
  note: run.note,
  startedAt: run.startedAt,
  endedAt: run.endedAt,
  canStop: isLive(run.runId),
  sessionId: run.sessionId,
});

/** The runs of a conversation, newest first. The page's own run is among them even before its record is written. */
async function runsOf(sessionId: string, runId?: string) {
  const records = await listRunRecords(isLive, 300);
  const own = records.filter((run) => run.sessionId === sessionId).map((run) => run.runId);
  return { own: [...new Set([...(runId && isLive(runId) && !records.some((run) => run.runId === runId && run.sessionId !== sessionId) ? [runId] : []), ...own])], started: records.filter((run) => run.startedBy === sessionId) };
}

/** The task list saved for the conversation, read for the words of its items. Unreadable or missing: none. */
function savedItems(root: string, sessionId: string): Array<{ id: string; text: string }> {
  try {
    const parsed = JSON.parse(readFileSync(todoFile(root, sessionId), 'utf8')) as { items?: Array<{ id?: unknown; text?: unknown }> };
    return (parsed.items ?? []).filter((item): item is { id: string; text: string } => typeof item.id === 'string' && typeof item.text === 'string');
  } catch {
    return [];
  }
}

/**
 * The helpers a team card reads, one view per helper, the first list that names it winning: the background helpers this process
 * holds, the foreground helpers still working, the run's log (which has how each one ended), then the foreground helpers that ended.
 * A foreground helper is not among the background ones, so without these it read as failed, "Did not start", while it worked.
 */
export function mergeHelperViews(...lists: ReadonlyArray<readonly HelperView[]>): HelperView[] {
  const seen = new Set<string>();
  const out: HelperView[] = [];
  for (const list of lists) for (const view of list) if (!seen.has(view.id)) {
    seen.add(view.id);
    out.push(view);
  }
  return out;
}

/** The helpers of a run that this process holds in memory: those still working, or those that ended. */
function workViews(runId: string, working: boolean): HelperView[] {
  return helperWorkOf(runId)
    .filter((entry) => (entry.state === 'running') === working)
    .map((entry): HelperView => ({
      id: entry.id,
      role: entry.role,
      task: firstLine(entry.task, 300),
      state: entry.state,
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      files: entry.files,
      reported: false,
    }));
}

/** The team card of the run's team, when the run's plan is a team of two or more members. The team file is read from the run's folder. */
async function teamCardFor(sessionId: string, runId: string): Promise<TeamCard | undefined> {
  const run = await readRunRecord(runId, isLive);
  if (!run) return undefined;
  const file = loadTeam(folderOfRun(run), helperHome(runId, sessionId));
  if (!file.team) return undefined;
  const controls = helpersForRun(runId);
  await controls?.ready?.();
  const helpers = mergeHelperViews(controls?.views() ?? [], workViews(runId, true), await pastHelpers(runId), workViews(runId, false));
  // Owners come from the live board only. The saved list gives the words of an item a restart or an ended run still names.
  const live = todoBoardOfRun(runId)?.list() ?? [];
  const known = new Set(live.map((item) => item.id));
  const saved = savedItems(folderOfRun(run), sessionId).filter((item) => !known.has(item.id)).map((item) => ({ id: item.id, text: item.text, owner: undefined }));
  return teamCardOf({ runId, team: file.team, mail: file.mail, helpers, boardItems: [...live, ...saved], live: isLive(runId) });
}

export async function listTasks(sessionId: string, runId?: string): Promise<{ running: TaskRow[]; finished: TaskRow[]; team?: TeamCard }> {
  const { own, started } = await runsOf(sessionId, runId);
  const helpers = (await Promise.all(own.slice(0, PAST_RUNS).map(helperRows))).flat();
  const rows = [...helpers, ...own.flatMap(commandRows), ...own.flatMap(itemRows), ...started.map(startedRow)];
  const team = runId ? await teamCardFor(sessionId, runId) : undefined;
  return {
    running: rows.filter((row) => row.state === 'running' || row.state === 'waiting').sort((a, b) => a.startedAt - b.startedAt),
    finished: rows.filter((row) => row.state !== 'running' && row.state !== 'waiting').sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)).slice(0, FINISHED_SHOWN),
    ...(team ? { team } : {}),
  };
}

/** A task is only read or stopped through the conversation it belongs to. */
async function find(sessionId: string, runId: string | undefined, id: string): Promise<TaskRow | undefined> {
  const { running, finished } = await listTasks(sessionId, runId);
  return [...running, ...finished].find((row) => row.id === id);
}

const helperParts = (id: string) => {
  const at = id.lastIndexOf('/');
  return { runId: id.slice('helper:'.length, at), helperId: id.slice(at + 1) };
};

const MAX_COMMAND_SHOWN = 4_000;

/** The team's messages to or from one helper, whole. Read from the conversation's team file, in the run's folder. */
async function helperMail(runId: string, sessionId: string, helperId: string): Promise<NonNullable<TaskDetail['mail']>> {
  const run = await readRunRecord(runId, isLive);
  if (!run) return [];
  return loadTeam(folderOfRun(run), helperHome(runId, sessionId)).mail
    .filter((mail) => mail.to === helperId || mail.from === helperId)
    .map((mail) => ({ from: mail.from, to: mail.to, text: redactSecretText(mail.text), state: mail.state, sentAt: mail.sentAt }));
}

export async function readTask(sessionId: string, runId: string | undefined, id: string): Promise<TaskDetail | null> {
  const row = await find(sessionId, runId, id);
  if (!row) return null;
  if (row.kind === 'command') {
    const job = getBackgroundJob(id.slice('command:'.length));
    return job ? { text: `$ ${redactSecretText(job.command.length > MAX_COMMAND_SHOWN ? `${job.command.slice(0, MAX_COMMAND_SHOWN)} …` : job.command)}\n${redactSecretText(job.output)}` } : null;
  }
  if (row.kind === 'run') return { text: row.note ?? '' };
  if (row.kind === 'item') {
    const item = todoBoardOfRun(id.slice('item:'.length, id.lastIndexOf('/')))?.list().find((candidate) => candidate.id === id.slice(id.lastIndexOf('/') + 1));
    return { text: [item?.text ?? row.title, row.note ?? ''].filter(Boolean).join('\n') };
  }
  const helper = helperParts(id);
  const seen = readHelperWork(helper.runId, helper.helperId);
  const controls = helpersForRun(helper.runId);
  const report = controls?.report(helper.helperId) ?? seen?.report ?? (seen ? undefined : (await pastHelpers(helper.runId)).find((view) => view.id === helper.helperId)?.report);
  const mail = await helperMail(helper.runId, sessionId, helper.helperId);
  return { text: seen ? redactSecretText(seen.task) : undefined, steps: seen?.steps ?? [], report: report && redactSecretText(report), ...(mail.length ? { mail } : {}) };
}

/** Stops one task, or with no id every one that can be. Returns how many were told to stop. */
export async function stopTasks(sessionId: string, runId: string | undefined, id?: string): Promise<number> {
  const { running } = await listTasks(sessionId, runId);
  let stopped = 0;
  for (const row of running) {
    if (!row.canStop || (id !== undefined && row.id !== id)) continue;
    if (row.kind === 'command') jobControllers.get(row.id.slice('command:'.length))?.controller.abort(STOPPED_BY_PERSON);
    else if (row.kind === 'run') abortRun(row.id, 'Stopped from the conversation that started it.');
    else {
      const helper = helperParts(row.id);
      // Its own control first: that is what records that the person did it, which the agent's report then says.
      const told = stopHelperWork(helper.runId, helper.helperId);
      if (!helpersForRun(helper.runId)?.stop(helper.helperId).ok && !told) continue;
    }
    stopped += 1;
  }
  return stopped;
}

export async function messageTask(sessionId: string, runId: string | undefined, id: string, text: string): Promise<{ ok: boolean; text: string }> {
  const row = await find(sessionId, runId, id);
  const helper = helperParts(id);
  if (!row?.canMessage) return { ok: false, text: 'It has ended or cannot read messages.' };
  return helpersForRun(helper.runId)?.message(helper.helperId, text) ?? { ok: false, text: 'It has ended.' };
}
