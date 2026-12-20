import { EXIT, isLocalServerUrl } from './exec';

/**
 * `codoptic rewind [run-id] [--yes] [--json]`: go back to how the project was when a run started (Claude Code /rewind, Codex undo).
 * It calls the server's by-run restore route, so the whole-tree snapshot, the workspace lock that refuses a rewind while another
 * run is changing the project, and the undo snapshot all apply unchanged. Without --yes it only shows what would change.
 */
export interface RewindOptions {
  /** Empty means the folder's most recent run; the command resolves it from the session record. */
  runId: string;
  yes: boolean;
  json: boolean;
  cwd: string;
  baseUrl: string;
}

export type RewindArgs = { ok: true; options: RewindOptions } | { ok: false; error: string };

export const REWIND_USAGE = 'codoptic rewind [run-id] [--yes] [--json] [--cwd <dir>] [--base-url <url>] [--allow-remote]';

export function parseRewindArgs(argv: string[], env: Record<string, string | undefined>, cwd: string): RewindArgs {
  const options: RewindOptions = { runId: '', yes: false, json: false, cwd, baseUrl: env.CODOPTIC_URL?.trim() || 'http://127.0.0.1:3000' };
  let allowRemote = false;
  const args = [...argv];
  while (args.length) {
    const arg = args.shift()!;
    if (arg === '--yes' || arg === '-y') options.yes = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--allow-remote') allowRemote = true;
    else if (arg === '--cwd' || arg === '--base-url') {
      const value = args.shift();
      if (!value || value.startsWith('--')) return { ok: false, error: `${arg} needs a value.` };
      if (arg === '--cwd') options.cwd = value;
      else options.baseUrl = value;
    } else if (arg.startsWith('-')) {
      return { ok: false, error: `unknown option "${arg}" for rewind. Usage: ${REWIND_USAGE}` };
    } else if (options.runId) {
      return { ok: false, error: 'rewind takes one run id. Usage: ' + REWIND_USAGE };
    } else options.runId = arg;
  }
  if (!allowRemote && !isLocalServerUrl(options.baseUrl)) {
    return { ok: false, error: `${options.baseUrl} is not this machine. The API token is sent to the server, so pass --allow-remote if that is what you mean.` };
  }
  return { ok: true, options };
}

export interface RewindDeps {
  fetch: typeof fetch;
  /** Request headers carrying the API token. */
  headers: () => Record<string, string>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

interface Change {
  path: string;
  status: 'added' | 'modified' | 'deleted';
}

const SHOWN_FILES = 40;

function describeChange(change: Change): string {
  // What a rewind does is the opposite of what happened since the snapshot: a file the run added is removed.
  const verb = change.status === 'added' ? 'removed' : change.status === 'deleted' ? 'restored' : 'restored';
  return `  ${change.status.padEnd(9)} ${change.path}  (${verb})`;
}

export async function runRewind(options: RewindOptions, deps: RewindDeps): Promise<number> {
  const url = `${options.baseUrl.replace(/\/+$/, '')}/api/code-space/checkpoints/by-run/${encodeURIComponent(options.runId)}/restore`;
  const headers = { ...deps.headers(), 'Content-Type': 'application/json' };
  let preview: { available?: boolean; snapshotId?: string; takenAt?: number; files?: Change[] };
  try {
    const response = await deps.fetch(url, { method: 'GET', headers });
    preview = (await response.json().catch(() => ({}))) as typeof preview;
    if (!response.ok) {
      deps.stderr(`codoptic: the server refused the request (HTTP ${response.status}).\n`);
      return EXIT.failed;
    }
  } catch (error) {
    deps.stderr(`codoptic: could not reach the server at ${options.baseUrl} (${error instanceof Error ? error.message : String(error)}). Start it with npm run dev or npm start.\n`);
    return EXIT.connection;
  }
  const files = Array.isArray(preview.files) ? preview.files.filter((item) => item && typeof item.path === 'string') : [];
  if (!preview.available) {
    deps.stderr(`codoptic: there is no snapshot for ${options.runId}, so there is nothing to rewind to. A run takes one when it starts in a project it can read.\n`);
    return EXIT.failed;
  }
  if (!options.yes) {
    if (options.json) {
      deps.stdout(`${JSON.stringify({ run_id: options.runId, available: true, applied: false, snapshot_id: preview.snapshotId, taken_at: preview.takenAt, files })}\n`);
      return EXIT.ok;
    }
    if (!files.length) {
      deps.stdout(`The project already matches how it was when ${options.runId} started: nothing to rewind.\n`);
      return EXIT.ok;
    }
    const lines = files.slice(0, SHOWN_FILES).map(describeChange);
    const more = files.length > SHOWN_FILES ? `\n  … and ${files.length - SHOWN_FILES} more` : '';
    deps.stdout(`Rewinding to the start of ${options.runId} would change ${files.length} file${files.length === 1 ? '' : 's'}:\n${lines.join('\n')}${more}\n\nTo do it: codoptic rewind ${options.runId} --yes\n`);
    return EXIT.ok;
  }
  if (!files.length) {
    deps.stdout(options.json ? `${JSON.stringify({ run_id: options.runId, available: true, applied: false, snapshot_id: preview.snapshotId, files })}\n` : `The project already matches how it was when ${options.runId} started: nothing to rewind.\n`);
    return EXIT.ok;
  }
  let outcome: { restored?: boolean; error?: string; files?: string[]; deleted?: string[]; skipped?: unknown[]; undoSnapshotId?: string; snapshotId?: string };
  try {
    const response = await deps.fetch(url, { method: 'POST', headers });
    outcome = (await response.json().catch(() => ({}))) as typeof outcome;
    if (!response.ok || !outcome.restored) {
      deps.stderr(`codoptic: not rewound. ${outcome.error ?? `The server refused the request (HTTP ${response.status}).`}${outcome.undoSnapshotId ? ` Your files before the attempt are in snapshot ${outcome.undoSnapshotId}.` : ''}\n`);
      return EXIT.failed;
    }
  } catch (error) {
    deps.stderr(`codoptic: could not reach the server at ${options.baseUrl} (${error instanceof Error ? error.message : String(error)}).\n`);
    return EXIT.connection;
  }
  const restored = outcome.files?.length ?? 0;
  const removed = outcome.deleted?.length ?? 0;
  const skipped = Array.isArray(outcome.skipped) ? outcome.skipped.length : 0;
  if (options.json) {
    deps.stdout(`${JSON.stringify({ run_id: options.runId, applied: true, snapshot_id: outcome.snapshotId, restored: outcome.files ?? [], removed: outcome.deleted ?? [], skipped: outcome.skipped ?? [], undo_snapshot_id: outcome.undoSnapshotId })}\n`);
    return EXIT.ok;
  }
  deps.stdout(`Rewound: ${restored} file${restored === 1 ? '' : 's'} restored, ${removed} removed${skipped ? `, ${skipped} skipped` : ''}.${outcome.undoSnapshotId ? `\nTo undo this rewind, restore snapshot ${outcome.undoSnapshotId}.` : ''}\n`);
  return EXIT.ok;
}
