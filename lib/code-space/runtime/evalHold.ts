import { AsyncLocalStorage } from 'node:async_hooks';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { readOnlyShellAvailable } from './sandboxRuntime';

/**
 * A comparison run (eval) may read, but nothing it does may leave its throwaway copy. The hold is an async scope, so every call
 * made inside the run is held: the run's own calls, a helper's, a script's and anything started from them. ToolExecutor.execute
 * asks `holdingWrites()` before any other check, so a tool added later is held too, unless it is on the read list below.
 * A name not on the list is a write.
 */
const scope = new AsyncLocalStorage<{ trustedCopy?: string }>();

/**
 * `trustedCopy` is the run's own copy of a project the person trusts. Trust is kept by folder, so a copy has none of its own, and
 * without it the agent or skill being compared is never loaded: both versions then answer the same (measured 1 Jan 2027).
 */
export function withWritesHeld<T>(run: () => Promise<T>, options: { trustedCopy?: string } = {}): Promise<T> {
  return scope.run(options.trustedCopy ? { trustedCopy: real(options.trustedCopy) } : {}, run);
}

/** The session id a comparison's runs carry. Only a comparison starts runs with it, so a restart can tell them apart. */
export function comparisonSessionId(id: string): string {
  return `eval-${id}`;
}

export function isComparisonSession(sessionId: string): boolean {
  return sessionId.startsWith('eval-');
}

export function holdingWrites(): boolean {
  return scope.getStore() !== undefined;
}

/** True only inside a comparison run, for its own copy of a project the person trusts. No grant is written anywhere. */
export function comparisonTrusts(root: string): boolean {
  const copy = scope.getStore()?.trustedCopy;
  return copy !== undefined && copy === real(root);
}

function real(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** Tools that only read the project or the run's own files. Anything else is a write while holding. */
export const HELD_READ_TOOLS: ReadonlySet<string> = new Set([
  'read_file', 'read_document', 'list_files', 'glob', 'search_text', 'repo_map', 'dependency_trace', 'lsp',
  'git_status', 'git_diff', 'git_blame', 'git_log', 'git_show', 'worktree_list',
  'read_artifact', 'grep_artifact', 'read_memory', 'list_memories', 'read_run', 'list_runs', 'search_sessions',
  'read_skill', 'read_lints', 'harness_context', 'knowledge_graph', 'job_output', 'job_list', 'load_tools', 'tool_search',
  'compile_diagram', 'attempt_completion',
]);

/**
 * Commands a comparison may run only inside the Mac sandbox (sandboxRuntime.ts): writes stay in the copy and its temporary folder,
 * and the network is off. Where that sandbox is not there, the command is held like a write and the panel says so.
 * run_script is sealed the same way: its own engine has no file or network access, and each tool call it makes still passes
 * this gate. run_validation_matrix runs the project's checks as a command, so it is sealed like run_command.
 */
export const SANDBOXED_TOOLS: ReadonlySet<string> = new Set(['run_command', 'run_script', 'run_validation_matrix']);

/** Helpers run under the same hold: every call a helper makes is checked by this gate in its own turn (the scope follows it). */
export const HELPER_TOOLS: ReadonlySet<string> = new Set(['spawn_subagent']);

/**
 * Writes to the run's own copy only. The copy is removed afterwards, so these cannot leave it. declare_work saves the run's
 * requirements under the copy's state folder: held, it answered "would run" each time and the model called it 380 times (V1-E6).
 */
export const HELD_COPY_WRITES: ReadonlySet<string> = new Set(['edit_file', 'create_files', 'create_directory', 'edit_notebook', 'declare_work']);

/** The sentence a held call gets back in place of its result. Nothing is changed or sent. */
export function heldWriteMessage(name: string): string {
  return `Test run: recorded that this would run ${name}. Nothing was changed or sent.`;
}

/**
 * The gate ToolExecutor.execute calls before any other check. Inside a comparison run it answers a write with "would do" and
 * returns nothing else: the call's dispatch is never reached. Returns null when the call may go on.
 */
export function heldByComparison(name: string, readsOnlyApp: (name: string) => boolean): { content: string; isError: false } | null {
  if (!holdingWrites()) return null;
  if (HELD_READ_TOOLS.has(name) || HELD_COPY_WRITES.has(name) || HELPER_TOOLS.has(name)) return null;
  if (name.startsWith('mcp__') && readsOnlyApp(name)) return null;
  if (SANDBOXED_TOOLS.has(name)) {
    if (readOnlyShellAvailable()) return null;
    return { content: SANDBOX_HELD_MESSAGE, isError: false };
  }
  return { content: heldWriteMessage(name), isError: false };
}

/** What a command gets back when no sandbox can hold it. Nothing is run. */
export const SANDBOX_HELD_MESSAGE = 'Test run: commands are held, because the Mac sandbox that keeps them inside the copy and off the network is not available here. Nothing was run.';
