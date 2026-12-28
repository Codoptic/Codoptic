import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentId } from '@/lib/agents/outside/types';
import { localDay } from '../ledger';
import type { ImportMeasure, ImportSourceId } from '../types';
import { importHome } from './home';
import { forEachMatchingLine } from './lines';

/**
 * One row of counts from another agent's log. `replyKey` is the agent's own id for one model reply, so a reply that its log
 * repeats (one line per content block, or a copy in a sub-agent's file) is counted once. Null when the log has no such id.
 */
export interface ImportRow {
  replyKey: string | null;
  day: string;
  agent: AgentId;
  model: string;
  project: string;
  session: string;
  replies: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface LogFile {
  /** Absolute path. Never stored: only its hash. */
  path: string;
  size: number;
  mtimeMs: number;
}

export interface SourceDefinition {
  id: ImportSourceId;
  name: string;
  measure: ImportMeasure;
  /** The folder under the home folder that holds the logs. */
  folder: string;
  /** False when the format is not read yet, or the folder has nothing to read on this Mac. */
  supported: boolean;
  /** Why it is not supported: nothing found here, or a format that is not read yet. */
  unsupported?: 'not_found' | 'not_yet';
  reason?: string;
  /** The log files of this source, found under the home folder. */
  find(home: string): Promise<LogFile[]>;
  /** Reads one file into rows. Only counts come out. */
  parse(file: LogFile, home: string): Promise<{ rows: ImportRow[]; bytes: number }>;
}

/** A stable, short, non-reversible name for a session or file: the hash of its id, never the id itself. */
export const hashName = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16);

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const folderName = (cwd: unknown): string => (typeof cwd === 'string' && cwd.trim() ? path.basename(cwd.trim()) : '');
const dayOf = (timestamp: unknown): string | null => {
  const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  return Number.isFinite(at) ? localDay(at) : null;
};

/** Walks a folder and keeps the files a test accepts. Symbolic links are not followed, so a link cannot send the scan elsewhere. */
export async function walkFiles(dir: string, keep: (name: string, full: string) => boolean): Promise<LogFile[]> {
  const out: LogFile[] = [];
  const visit = async (current: string): Promise<void> => {
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile() && keep(entry.name, full)) {
        const stat = await fs.stat(full).catch(() => null);
        if (stat) out.push({ path: full, size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
  };
  await visit(dir);
  return out;
}

/** Claude Code: one JSON line per event. A model reply is an `assistant` line whose message carries `usage` and a message id. */
async function parseClaude(file: LogFile): Promise<{ rows: ImportRow[]; bytes: number }> {
  const rows: ImportRow[] = [];
  const { bytes } = await forEachMatchingLine(file.path, [Buffer.from('"usage"')], (line) => {
    let value: Record<string, unknown>;
    try {
      value = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const message = value.message as Record<string, unknown> | undefined;
    const usage = message?.usage as Record<string, unknown> | undefined;
    if (value.type !== 'assistant' || !usage || typeof message?.id !== 'string') return;
    const model = typeof message.model === 'string' ? message.model : '';
    if (!model || model === '<synthetic>') return;
    const day = dayOf(value.timestamp);
    if (!day) return;
    const cacheRead = num(usage.cache_read_input_tokens);
    const cacheWrite = num(usage.cache_creation_input_tokens);
    const fresh = num(usage.input_tokens);
    const output = num(usage.output_tokens);
    if (fresh + cacheRead + cacheWrite + output === 0) return;
    rows.push({
      replyKey: `claude:${message.id}`,
      day,
      agent: 'claude-code',
      model,
      project: folderName(value.cwd),
      session: typeof value.sessionId === 'string' ? hashName(value.sessionId) : hashName(file.path),
      replies: 1,
      // Input is everything the model read: fresh input plus what came from the cache or was written to it.
      input: fresh + cacheRead + cacheWrite,
      output,
      cacheRead,
      cacheWrite,
    });
  });
  return { rows, bytes };
}

/**
 * Codex: the counter in `token_count` events is cumulative for the session, so each reply is the change since the one before. A
 * repeat of the same counter is skipped; a counter that goes down (the log was restarted) counts the last turn as it stands.
 */
async function parseCodex(file: LogFile): Promise<{ rows: ImportRow[]; bytes: number }> {
  const rows: ImportRow[] = [];
  let model = 'unknown';
  let project = '';
  let session = hashName(file.path);
  let previous: { input: number; output: number; cached: number; cacheWrite: number } | null = null;
  const { bytes } = await forEachMatchingLine(file.path, [Buffer.from('"token_count"'), Buffer.from('"turn_context"'), Buffer.from('"session_meta"')], (line) => {
    let value: { type?: unknown; timestamp?: unknown; payload?: Record<string, unknown> };
    try {
      value = JSON.parse(line) as typeof value;
    } catch {
      return;
    }
    const payload = value.payload ?? {};
    if (value.type === 'session_meta') {
      project = folderName(payload.cwd) || project;
      const id = payload.id ?? payload.session_id;
      if (typeof id === 'string') session = hashName(id);
      return;
    }
    if (value.type === 'turn_context') {
      if (typeof payload.model === 'string' && payload.model) model = payload.model;
      return;
    }
    if (value.type !== 'event_msg' || payload.type !== 'token_count') return;
    const info = payload.info as { total_token_usage?: Record<string, unknown>; last_token_usage?: Record<string, unknown> } | null | undefined;
    const total = info?.total_token_usage;
    if (!total) return;
    const now = {
      input: num(total.input_tokens),
      output: num(total.output_tokens),
      cached: num(total.cached_input_tokens),
      cacheWrite: num(total.cache_write_input_tokens),
    };
    const day = dayOf(value.timestamp);
    if (!day) return;
    let delta: { input: number; output: number; cached: number; cacheWrite: number };
    if (!previous) delta = now;
    else if (now.input === previous.input && now.output === previous.output && now.cached === previous.cached) return;
    else if (now.input < previous.input || now.output < previous.output) delta = info?.last_token_usage ? {
      input: num(info.last_token_usage.input_tokens),
      output: num(info.last_token_usage.output_tokens),
      cached: num(info.last_token_usage.cached_input_tokens),
      cacheWrite: num(info.last_token_usage.cache_write_input_tokens),
    } : now;
    else delta = { input: now.input - previous.input, output: now.output - previous.output, cached: now.cached - previous.cached, cacheWrite: now.cacheWrite - previous.cacheWrite };
    previous = now;
    if (delta.input + delta.output === 0) return;
    rows.push({ replyKey: null, day, agent: 'codex', model, project, session, replies: 1, input: delta.input, output: delta.output, cacheRead: delta.cached, cacheWrite: delta.cacheWrite });
  });
  return { rows, bytes };
}

/**
 * Cursor keeps one transcript per conversation, with no token counts and no time stamps inside it. The only honest figures are
 * that the conversation existed and when it last changed, so each one counts as a session on the day of its last change.
 */
async function parseCursor(file: LogFile): Promise<{ rows: ImportRow[]; bytes: number }> {
  const parts = file.path.split(path.sep);
  const at = parts.lastIndexOf('projects');
  const project = at >= 0 && parts[at + 1] ? parts[at + 1]!.replace(/^Users-[^-]+-/, '') : '';
  const day = localDay(file.mtimeMs);
  const session = hashName(path.basename(file.path, '.jsonl'));
  return { rows: [{ replyKey: null, day, agent: 'cursor', model: 'unknown', project, session, replies: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }], bytes: 0 };
}

const jsonlUnder = (sub: string) => (name: string, full: string) => name.endsWith('.jsonl') && full.includes(sub);

export const SOURCES: readonly SourceDefinition[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    measure: 'tokens',
    folder: '.claude/projects',
    supported: true,
    find: (home) => walkFiles(path.join(home, '.claude', 'projects'), (name) => name.endsWith('.jsonl')),
    parse: parseClaude,
  },
  {
    id: 'codex',
    name: 'Codex',
    measure: 'tokens',
    folder: '.codex/sessions',
    supported: true,
    find: (home) => walkFiles(path.join(home, '.codex', 'sessions'), (name) => name.endsWith('.jsonl')),
    parse: parseCodex,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    measure: 'activity',
    folder: '.cursor/projects',
    supported: true,
    find: (home) => walkFiles(path.join(home, '.cursor', 'projects'), jsonlUnder(`${path.sep}agent-transcripts${path.sep}`)),
    parse: parseCursor,
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    measure: 'none',
    folder: '.gemini',
    supported: false,
    unsupported: 'not_found',
    reason: 'No session logs for the Gemini CLI were found in this folder on this Mac, so there is nothing to read.',
    find: async () => [],
    parse: async () => ({ rows: [], bytes: 0 }),
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    measure: 'none',
    folder: '.local/share/opencode',
    supported: false,
    unsupported: 'not_yet',
    reason: 'OpenCode keeps its usage in a database. Codoptic does not read that database yet.',
    find: async () => [],
    parse: async () => ({ rows: [], bytes: 0 }),
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    measure: 'none',
    folder: '.gemini/antigravity/conversations',
    supported: false,
    unsupported: 'not_yet',
    reason: 'Antigravity keeps its conversations in database files. Codoptic does not read those yet.',
    find: async () => [],
    parse: async () => ({ rows: [], bytes: 0 }),
  },
];

export const sourceById = (id: string): SourceDefinition | undefined => SOURCES.find((source) => source.id === id);

/** The absolute folder of a source, under the home folder that the tests can move. */
export const sourceFolder = (source: SourceDefinition, home = importHome()): string => path.join(home, source.folder);
