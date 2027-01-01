import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatMessage } from '@/lib/agent/providers';
import { processShared } from '@/lib/processShared';
import { redactSecretText } from '@/lib/security/secrets';
import type { HelperState } from './helperBoard';

/**
 * What each helper of a run did, for the person to open and read: one that works in the background and one the main agent waits
 * for. While it works its conversation is read as it stands; once it ends only the readable steps are kept, in memory and on disk.
 */
export interface HelperStep {
  kind: 'said' | 'did';
  text: string;
  /** What a tool answered, shortened. */
  detail?: string;
  failed?: boolean;
}

export interface HelperWork {
  runId: string;
  id: string;
  role: string;
  task: string;
  files?: string[];
  startedAt: number;
  endedAt?: number;
  state: HelperState;
  read?: () => ChatMessage[];
  steps: HelperStep[];
  /** Words of the turn still being written, shown until the turn is saved on the thread. */
  draft?: string;
  stop: AbortController;
  report?: string;
}

interface SavedHelperWork {
  runId: string;
  id: string;
  role: string;
  task: string;
  files?: string[];
  startedAt: number;
  endedAt?: number;
  state: HelperState;
  steps: HelperStep[];
  report?: string;
}

const KEPT = 80;
const STEPS_SHOWN = 200;
const work = processShared('helperWork', () => new Map<string, HelperWork>());
const listeners = processShared('helperWork.listeners', () => new Set<(runId: string, id: string) => void>());

function noteChange(runId: string, id: string): void {
  for (const listener of listeners) listener(runId, id);
}

/** Told when a helper's conversation changes, so a live pane can refresh without waiting for the next poll. */
export function onHelperWorkChange(listener: (runId: string, id: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);

/** The part of a tool call that says what it was about: the file, the command, the search, or the question. */
function subject(input: Record<string, unknown> | undefined): string {
  for (const key of ['command', 'path', 'filePath', 'pattern', 'query', 'url', 'question', 'jobId', 'id', 'summary']) if (typeof input?.[key] === 'string') return clip(String(input[key]).split('\n')[0]!, 200);
  const files = input?.files ?? input?.edits ?? input?.paths;
  if (Array.isArray(files)) return clip(files.map((file) => (typeof file === 'string' ? file : String((file as { path?: unknown }).path ?? ''))).filter(Boolean).join(', '), 200);
  return '';
}

const DID_WORDS: Record<string, string> = {
  read_file: 'Read', search_text: 'Search', glob: 'Find', list_files: 'List', edit_file: 'Edit', edit_notebook: 'Edit notebook', create_files: 'Write',
  apply_patch: 'Patch', run_command: 'Ran', run_validation_matrix: 'Run project checks', git_status: 'Looked at what changed',
  git_diff: 'Looked at the changes', git_blame: 'Looked at who changed a file', git_log: 'Looked at recent commits',
  git_show: 'Looked at a commit', worktree_list: 'Listed the worktrees', knowledge_graph: 'Looked at the project graph',
};

/** "Read README.md", not "read_file README.md": the same kind of line the main conversation shows. */
export function didText(name: string, input: Record<string, unknown> | undefined): string {
  const about = subject(input);
  if (name === 'read_file') return `Read ${about || 'file'}`;
  if (name === 'search_text') return about ? `Search "${about}"` : 'Search';
  if (name === 'run_command') return about ? `Ran ${about}` : 'Ran a command';
  const verb = DID_WORDS[name] ?? name.replace(/_/g, ' ');
  return [verb, about].filter(Boolean).join(' ');
}

/** A helper's conversation as steps, newest last. The task it was given is shown apart from them. */
export function helperSteps(messages: readonly ChatMessage[], draft?: string): HelperStep[] {
  const steps: HelperStep[] = [];
  const calls = new Map<string, HelperStep>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      if (message.content.trim()) steps.push({ kind: 'said', text: clip(redactSecretText(message.content.trim()), 4_000) });
      for (const call of message.toolCalls ?? []) {
        // Its last call is its report, which is shown below the steps.
        if (call.name === 'attempt_completion') continue;
        const step: HelperStep = { kind: 'did', text: redactSecretText(didText(call.name, call.input)) };
        calls.set(call.id, step);
        steps.push(step);
      }
    }
    for (const result of message.toolResults ?? []) {
      const step = calls.get(result.toolCallId);
      if (step) Object.assign(step, { detail: clip(redactSecretText(result.content), 2_000), ...(result.isError ? { failed: true } : {}) });
    }
  }
  const live = draft?.trim();
  if (live) {
    const said = clip(redactSecretText(live), 4_000);
    const last = steps.at(-1);
    // The saved turn and the live draft are the same words once the turn lands: keep one.
    if (last?.kind === 'said' && (said.startsWith(last.text) || last.text.startsWith(said))) last.text = said.length >= last.text.length ? said : last.text;
    else if (last?.kind !== 'said' || last.text !== said) steps.push({ kind: 'said', text: said });
  }
  return steps.slice(-STEPS_SHOWN);
}

const keyOf = (runId: string, id: string) => `${runId}/${id}`;

const storeRoot = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_helper-work');
const folderOf = (runId: string) => path.join(storeRoot(), digest(runId));
const fileOf = (runId: string, id: string) => path.join(folderOf(runId), `${digest(id)}.json`);

/** Tests write nothing unless CODOPTIC_STATE_DIR names a temporary folder. */
function canPersist(): boolean {
  return !(process.env.VITEST && !process.env.CODOPTIC_STATE_DIR);
}

function persist(entry: SavedHelperWork): void {
  if (!canPersist() || entry.state === 'running') return;
  try {
    mkdirSync(folderOf(entry.runId), { recursive: true });
    writeFileSync(fileOf(entry.runId, entry.id), JSON.stringify({
      runId: entry.runId,
      id: entry.id,
      role: entry.role,
      task: entry.task,
      files: entry.files,
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      state: entry.state,
      steps: entry.steps,
      report: entry.report,
    }));
  } catch {
    // The person can still read the helper while this process holds it.
  }
}

function readSaved(runId: string, id: string): SavedHelperWork | null {
  if (!canPersist()) return null;
  try {
    const saved = JSON.parse(readFileSync(fileOf(runId, id), 'utf8')) as SavedHelperWork;
    return saved.runId === runId && saved.id === id ? saved : null;
  } catch {
    return null;
  }
}

/** Called as a helper starts, or goes on with a new task. Its `signal` is aborted when the person stops it. */
export function beginHelperWork(init: { runId: string; id: string; role: string; task: string; files?: string[]; read: () => ChatMessage[] }): { signal: AbortSignal; end(state: HelperState, report?: string): void } {
  const entry: HelperWork = { ...init, startedAt: Date.now(), state: 'running', steps: [], stop: new AbortController() };
  work.delete(keyOf(init.runId, init.id));
  work.set(keyOf(init.runId, init.id), entry);
  noteChange(init.runId, init.id);
  for (const [key, old] of work) {
    if (work.size <= KEPT) break;
    if (old.state !== 'running') {
      persist(old);
      work.delete(key);
    }
  }
  return {
    signal: entry.stop.signal,
    end: (state, report) => {
      if (entry.state !== 'running') return;
      entry.steps = helperSteps(init.read(), entry.draft);
      Object.assign(entry, { state, report, endedAt: Date.now(), read: undefined, draft: undefined });
      persist(entry);
      noteChange(entry.runId, entry.id);
    },
  };
}

export function helperWorkOf(runId: string): HelperWork[] {
  return [...work.values()].filter((entry) => entry.runId === runId);
}

/** Finished helpers kept on disk, for a restart or after the in-memory cap dropped them. */
export function savedHelperWorkOf(runId: string): SavedHelperWork[] {
  if (!canPersist()) return [];
  try {
    return readdirSync(folderOf(runId)).flatMap((name) => {
      if (!name.endsWith('.json')) return [];
      try {
        const saved = JSON.parse(readFileSync(path.join(folderOf(runId), name), 'utf8')) as SavedHelperWork;
        return saved.runId === runId && typeof saved.id === 'string' ? [saved] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

export function readHelperWork(runId: string, id: string): { task: string; steps: HelperStep[]; report?: string } | null {
  const entry = work.get(keyOf(runId, id));
  if (entry) return { task: entry.task, steps: entry.read ? helperSteps(entry.read(), entry.draft) : entry.steps, report: entry.report };
  const saved = readSaved(runId, id);
  return saved ? { task: saved.task, steps: saved.steps, report: saved.report } : null;
}

/** Drops the in-memory helper conversations. Disk copies stay, as they would after a restart. */
export function forgetHelperWorkMemory(): void {
  work.clear();
}

/** Called as a helper's words arrive, so the person can read them while the turn is still being written. */
export function noteHelperDraft(runId: string, id: string, delta: string, fresh = false): void {
  const entry = work.get(keyOf(runId, id));
  if (!entry || entry.state !== 'running') return;
  entry.draft = fresh ? delta : `${entry.draft ?? ''}${delta}`;
  noteChange(runId, id);
}

/** Ends one helper. The main agent goes on, and is told the person stopped it. */
export function stopHelperWork(runId: string, id: string): boolean {
  const entry = work.get(keyOf(runId, id));
  if (entry?.state !== 'running' || entry.stop.signal.aborted) return false;
  entry.stop.abort();
  return true;
}
