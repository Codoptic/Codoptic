import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A comparison run (eval) may read, but nothing it does may leave its throwaway copy. The hold is an async scope, so every call
 * made inside the run is held: the run's own calls, a helper's, a script's and anything started from them. ToolExecutor.execute
 * asks `holdingWrites()` before any other check, so a tool added later is held too, unless it is on the read list below.
 * A name not on the list is a write.
 */
const scope = new AsyncLocalStorage<true>();

export function withWritesHeld<T>(run: () => Promise<T>): Promise<T> {
  return scope.run(true, run);
}

export function holdingWrites(): boolean {
  return scope.getStore() === true;
}

/** Tools that only read the project or the run's own files. Anything else is a write while holding. */
export const HELD_READ_TOOLS: ReadonlySet<string> = new Set([
  'read_file', 'read_document', 'list_files', 'glob', 'search_text', 'repo_map', 'dependency_trace', 'lsp',
  'git_status', 'git_diff', 'git_blame', 'git_log', 'git_show', 'worktree_list',
  'read_artifact', 'grep_artifact', 'read_memory', 'list_memories', 'read_run', 'list_runs', 'search_sessions',
  'read_skill', 'read_lints', 'harness_context', 'knowledge_graph', 'job_output', 'job_list', 'load_tools', 'tool_search',
  'compile_diagram', 'attempt_completion',
]);

/** Writes to the run's own copy only. The copy is removed afterwards, so these cannot leave it. */
export const HELD_COPY_WRITES: ReadonlySet<string> = new Set(['edit_file', 'create_files', 'create_directory', 'edit_notebook']);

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
  if (HELD_READ_TOOLS.has(name) || HELD_COPY_WRITES.has(name)) return null;
  if (name.startsWith('mcp__') && readsOnlyApp(name)) return null;
  return { content: heldWriteMessage(name), isError: false };
}
