/**
 * `codoptic export <session> [file] [--json]`: one session's conversation as one file, for a person to keep or share.
 *
 * The file holds the person's messages and the agent's answers, run by run, and the names of the files the runs changed.
 * Every text goes through redactSecretText first, file names too. It holds no token, no key, no .env value and no tool output.
 * It does not hold usage rows: the usage record keeps no session id, so those rows cannot be tied to one session.
 *
 * The file is written with mode 0600 and is never written over an existing file. The session is read from the running server.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { redactSecretText } from '@/lib/security/secrets';
import { EXIT } from '../code-space/cli/exec';
import { RunClient, RunCommandError } from '../code-space/cli/runClient';

export const EXPORT_HELP = `Usage: codoptic export <session> [file] [--json]

Writes one session's conversation to a file: the messages and answers run by run, and the names of the files the
runs changed. No token, key or .env value is written, and the file is not readable by other users (mode 0600).

  <session>   The session id, from codoptic sessions
  [file]      Where to write it. Default: codoptic-<session>.md in this folder. An existing file is never replaced.
  --json      Write JSON instead of Markdown
  --base-url  The Codoptic server (default CODOPTIC_URL or http://127.0.0.1:3000); it must be this machine`;

const MAX_PAGES = 500;
const EVENT_PAGE = 2000;

export interface ExportOptions {
  sessionId: string;
  file: string;
  json: boolean;
}

export type ExportParse = { ok: true; options: ExportOptions } | { ok: false; error: string } | { ok: false; help: true };

export function parseExportArgs(argv: string[], cwd: string): ExportParse {
  const words: string[] = [];
  let json = false;
  for (const arg of argv) {
    if (arg === '--json') json = true;
    else if (arg === '-h' || arg === '--help') return { ok: false, help: true };
    else if (arg.startsWith('-') && arg.length > 1) return { ok: false, error: `Unknown option ${arg}. Run codoptic export --help.` };
    else words.push(arg);
  }
  const [sessionId, file] = words;
  if (!sessionId) return { ok: false, error: 'Name the session: codoptic export <session> [file]. codoptic sessions lists them.' };
  if (!/^[\w.:-]{1,100}$/.test(sessionId)) return { ok: false, error: 'A session id has letters, digits and . : _ - only.' };
  if (words.length > 2) return { ok: false, error: 'Too many names. Usage: codoptic export <session> [file] [--json]' };
  const extension = json ? 'json' : 'md';
  const safeName = sessionId.replace(/[^\w.-]/g, '_');
  return { ok: true, options: { sessionId, file: path.resolve(cwd, file ?? `codoptic-${safeName}.${extension}`), json } };
}

export interface ExportMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface ExportRun {
  runId: string;
  mode: string;
  state: string;
  startedAt: string;
  messages: ExportMessage[];
  filesChanged: string[];
}

export interface SessionExport {
  format: 'codoptic-session-export';
  version: 1;
  sessionId: string;
  projectName: string;
  exportedAt: string;
  runs: ExportRun[];
  /** Set when the run's events were cut at the page limit; the file then says so. */
  truncated: boolean;
}

/** The run's record: its request is what the person typed, which a run does not always store as an event. */
async function requestOf(client: RunClient, runId: string): Promise<string | null> {
  const body = await client.json<{ run?: { request?: unknown } }>(`/api/code-space/runs/${encodeURIComponent(runId)}?summary=0`).catch(() => null);
  return typeof body?.run?.request === 'string' && body.run.request.trim() ? body.run.request : null;
}

interface RunRecord {
  runId: string;
  sessionId: string;
  mode: string;
  state: string;
  startedAt: number;
  projectName?: string;
}

/** The session's runs, oldest first, read from the server's board. */
async function runsOfSession(client: RunClient, sessionId: string): Promise<RunRecord[]> {
  const board = await client.board(sessionId);
  return board.filter((run) => run.sessionId === sessionId).map((run) => ({ runId: run.runId, sessionId: run.sessionId, mode: run.mode, state: run.state, startedAt: run.startedAt, projectName: run.projectName })).sort((a, b) => a.startedAt - b.startedAt || a.runId.localeCompare(b.runId));
}

interface StoredEvent {
  sequence: number;
  type: string;
  payload?: Record<string, unknown>;
}

async function eventsOf(client: RunClient, runId: string): Promise<{ events: StoredEvent[]; truncated: boolean }> {
  const events: StoredEvent[] = [];
  let after = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const body = await client.json<{ events?: StoredEvent[]; nextAfter?: number | null; hasMore?: boolean }>(`/api/code-space/runs/${encodeURIComponent(runId)}/events?after=${after}&limit=${EVENT_PAGE}`);
    events.push(...(body.events ?? []));
    if (!body.hasMore || body.nextAfter == null) return { events, truncated: false };
    after = body.nextAfter;
  }
  return { events, truncated: true };
}

/** Gathers the session. Text is scrubbed here, so nothing downstream can forget to. */
export async function collectSessionExport(client: RunClient, sessionId: string, env: Record<string, string | undefined>, now: Date): Promise<SessionExport> {
  const scrub = (text: string) => redactSecretText(text, env as NodeJS.ProcessEnv);
  const runs = await runsOfSession(client, sessionId);
  if (runs.length === 0) throw new RunCommandError(`No session named ${sessionId} is on this server. codoptic sessions lists the ones this folder used.`, EXIT.usage);
  let truncated = false;
  let projectName = '';
  const out: ExportRun[] = [];
  for (const run of runs) {
    const { events, truncated: cut } = await eventsOf(client, run.runId);
    truncated ||= cut;
    projectName ||= run.projectName ?? '';
    const messages: ExportMessage[] = [];
    let filesChanged: string[] = [];
    const request = await requestOf(client, run.runId);
    // The request goes first. A run that stored its own user message as an event is not given the request a second time.
    const stored = events.some((event) => event.type === 'message.user.created' && typeof event.payload?.content === 'string');
    if (request && !stored) messages.push({ role: 'user', text: scrub(request) });
    for (const event of events) {
      const payload = event.payload ?? {};
      if (event.type === 'message.user.created' && typeof payload.content === 'string') messages.push({ role: 'user', text: scrub(payload.content) });
      else if (event.type === 'message.assistant.completed' && typeof payload.content === 'string' && payload.content.trim()) messages.push({ role: 'assistant', text: scrub(payload.content) });
      else if (event.type === 'run.completed' && Array.isArray(payload.filesChanged)) filesChanged = payload.filesChanged.filter((item): item is string => typeof item === 'string').map(scrub);
    }
    out.push({ runId: scrub(run.runId), mode: scrub(run.mode), state: scrub(run.state), startedAt: new Date(run.startedAt).toISOString(), messages, filesChanged: [...new Set(filesChanged)] });
  }
  return { format: 'codoptic-session-export', version: 1, sessionId: scrub(sessionId), projectName: scrub(projectName), exportedAt: now.toISOString(), runs: out, truncated };
}

export function renderMarkdown(data: SessionExport): string {
  const lines: string[] = [`# Codoptic session ${data.sessionId}`, '', `Project: ${data.projectName || 'unknown'}. Exported ${data.exportedAt}.`, ''];
  if (data.truncated) lines.push('Note: a run was longer than the export reads, so the end of it is missing.', '');
  for (const [index, run] of data.runs.entries()) {
    lines.push(`## Run ${index + 1}: ${run.state}, ${run.mode} mode, started ${run.startedAt}`, '');
    for (const message of run.messages) lines.push(`**${message.role === 'user' ? 'You' : 'Codoptic'}:**`, '', message.text, '');
    if (run.filesChanged.length) lines.push('Files changed:', ...run.filesChanged.map((name) => `- ${name}`), '');
  }
  if (data.runs.length === 0) lines.push('No runs in this session.', '');
  return `${lines.join('\n')}`;
}

/** Writes the file with mode 0600, never over an existing one, and names a full disk instead of a raw error. */
export async function writeExportFile(file: string, text: string): Promise<void> {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(temp, text, { mode: 0o600, flag: 'wx' });
    // link fails when the name is taken, so an export never replaces a file that was there before.
    await fs.link(temp, file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw new RunCommandError(`${path.basename(file)} already exists. Choose another file name; an export never replaces a file.`, EXIT.usage);
    if (code === 'ENOSPC') throw new RunCommandError('The disk is full, so the export was not written. Free some space and try again.', EXIT.failed);
    throw new RunCommandError(`The export could not be written: ${code ?? 'an unknown error'}.`, EXIT.failed);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => undefined);
  }
  // A file linked in from the temp name keeps the mode; make sure no wider mode was left.
  await fs.chmod(file, 0o600).catch(() => undefined);
}

export interface ExportDeps {
  client: RunClient;
  cwd: string;
  env: Record<string, string | undefined>;
  now: () => Date;
  stdout: (text: string) => void;
}

export async function runExport(argv: string[], deps: ExportDeps): Promise<number> {
  const parsed = parseExportArgs(argv, deps.cwd);
  if (!parsed.ok) {
    if ('help' in parsed) {
      deps.stdout(`${EXPORT_HELP}\n`);
      return EXIT.ok;
    }
    throw new RunCommandError(parsed.error, EXIT.usage);
  }
  const { options } = parsed;
  const data = await collectSessionExport(deps.client, options.sessionId, deps.env, deps.now());
  const text = options.json ? `${JSON.stringify(data, null, 2)}\n` : renderMarkdown(data);
  // Checked again on the text itself: nothing that looks like a key may be written, even if a future field adds one.
  if (redactSecretText(text, deps.env as NodeJS.ProcessEnv) !== text) throw new RunCommandError('The export held text that looks like a secret, so it was not written.', EXIT.failed);
  await writeExportFile(options.file, text);
  deps.stdout(`Exported ${data.runs.length} run${data.runs.length === 1 ? '' : 's'} to ${path.basename(options.file)}.${data.truncated ? ' Some runs were cut short at the export limit.' : ''}\n`);
  return EXIT.ok;
}
