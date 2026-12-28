import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentId } from '@/lib/agents/outside/types';
import { localDay } from '../ledger';
import type { ImportMeasure, ImportSourceId } from '../types';
import { cursorProject, forgetCursorProjects } from './cursorProject';
import { importHome } from './home';
import { forEachMatchingLine } from './lines';
import { databaseFiles, openReadOnly } from './sqlite';
import { subagentIds } from './subagents';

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
  /** The conversation it belongs to, as far as this file says. Sessions are counted by this. */
  session: string;
  /** The file's own id when it can differ from `session`: the same one in two stores is counted once. */
  own?: string;
  /** Known to be a sub-agent, so never a session of its own. */
  child?: boolean;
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
  parse(file: LogFile, home: string): Promise<ParsedFile>;
  /**
   * For a log that keeps totals which only rise, and one time for them all: growth is booked on the day it is seen and earlier
   * days are left as they were. Matched by the file (one conversation each), or by session in a database that holds many.
   */
  growing?: 'file' | 'session';
  /** A reply can be in more than one file, so a file that goes means the others are read again. */
  sharedReplies?: boolean;
}

export interface ParsedFile {
  rows: ImportRow[];
  bytes: number;
  /** Hashed ids of the sub-agents this file says its session started. */
  children?: string[];
}

/** A stable, short, non-reversible name for a session or file: the hash of its id, never the id itself. */
export const hashName = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16);

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const folderName = (cwd: unknown): string => (typeof cwd === 'string' && cwd.trim() ? path.basename(cwd.trim()) : '');
const dayOf = (timestamp: unknown): string | null => {
  const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  return Number.isFinite(at) ? localDay(at) : null;
};

const dayOfMillis = (value: unknown): string | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? localDay(value) : null);

/** A model name from a column that holds either a plain name or a small JSON object with an `id`. Only the name is kept. */
function modelName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return 'unknown';
  const text = value.trim();
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object' && typeof (parsed as { id?: unknown }).id === 'string') return ((parsed as { id: string }).id.trim() || 'unknown').slice(0, 120);
  } catch {
    // Not JSON: the value is already a plain model name.
  }
  return text.slice(0, 120);
}

/** A stored time as text ("2026-12-07 01:28:41.548963+00:00"). A zero placeholder (the year 0001) or anything unreadable gives null. */
export function storedTime(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s, fraction, zone] = match;
  const at = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}.${(fraction ?? '0').slice(0, 3).padEnd(3, '0')}${zone ?? 'Z'}`);
  return Number.isFinite(at) && at > 0 ? at : null;
}

/** The last folder of a workspace, given as a file address (or a JSON list of them, of which the first is used). */
function folderOfWorkspace(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '';
  let first: unknown = value.trim();
  if (value.trim().startsWith('[')) {
    try {
      const list = JSON.parse(value) as unknown;
      first = Array.isArray(list) ? list.find((item) => typeof item === 'string') : '';
    } catch {
      return '';
    }
  }
  if (typeof first !== 'string' || !first.trim()) return '';
  try {
    const text = first.trim();
    const location = text.startsWith('file:') ? new URL(text).pathname : text;
    return path.basename(decodeURIComponent(location).replace(/\/+$/, ''));
  } catch {
    return '';
  }
}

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

/** The usual rule of thumb. Cursor and Grok Build keep no token counts, so this is all there is to go on. */
const CHARS_PER_TOKEN = 4;
const tokensIn = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);

/** A sub-agent can be named with or without this prefix; the id is the same one. */
const agentId = (name: string): string => name.replace(/^task-/, '');

/**
 * Cursor keeps one transcript per conversation, with no token counts and no time stamps inside it. Tokens are estimated from the
 * text, each message counted once: what the person wrote as input, what the model wrote (tool arguments included) as output. A
 * conversation is placed on the day its file last changed. A sub-agent's file (in `subagents/`) is counted under the conversation
 * that started it.
 */
async function parseCursor(file: LogFile): Promise<{ rows: ImportRow[]; bytes: number }> {
  const parts = file.path.split(path.sep);
  const at = parts.lastIndexOf('projects');
  const project = at >= 0 && parts[at + 1] ? await cursorProject(parts[at + 1]!) : '';
  const transcripts = parts.lastIndexOf('agent-transcripts');
  const conversation = (parts[transcripts + 1] ?? path.basename(file.path)).replace(/\.jsonl$/, '');
  let read = 0;
  let written = 0;
  let replies = 0;
  const { bytes } = await forEachMatchingLine(file.path, [Buffer.from('"role"')], (line) => {
    let value: { role?: unknown; message?: { content?: unknown } };
    try {
      value = JSON.parse(line) as typeof value;
    } catch {
      return;
    }
    const content = value.message?.content;
    if (!Array.isArray(content)) return;
    let chars = 0;
    for (const item of content as Array<{ text?: unknown; input?: unknown } | null>) {
      if (typeof item?.text === 'string') chars += item.text.length;
      if (item?.input !== undefined) chars += JSON.stringify(item.input).length;
    }
    if (value.role === 'assistant') {
      written += chars;
      replies += 1;
    } else if (value.role === 'user') read += chars;
  });
  const own = path.basename(file.path, '.jsonl');
  const row: ImportRow = {
    replyKey: null, day: localDay(file.mtimeMs), agent: 'cursor', model: 'unknown', project,
    session: hashName(agentId(conversation)), own: hashName(agentId(own)), child: parts.includes('subagents', transcripts + 1),
    replies, input: tokensIn(read), output: tokensIn(written), cacheRead: 0, cacheWrite: 0,
  };
  return { rows: [row], bytes };
}

/**
 * The length of each message in a Grok Build session, summed by role inside the query, so no message text is read into Codoptic.
 * The same table holds binary blobs under the same keys; only values that start as a message are looked at. It runs over one
 * slice of the keys at a time.
 */
const GROK_MESSAGES = `
  WITH message AS MATERIALIZED (
    SELECT CASE WHEN json_valid(CAST(value AS TEXT)) THEN jsonb(CAST(value AS TEXT)) END AS body
    FROM cursorDiskKV
    WHERE key > ? AND key <= ? AND substr(value, 1, 9) = CAST('{"role":"' AS BLOB)
  )
  SELECT json_extract(body, '$.role') AS role, COUNT(*) AS messages,
    SUM(CASE json_type(body, '$.content')
      WHEN 'text' THEN length(json_extract(body, '$.content'))
      WHEN 'array' THEN (
        SELECT COALESCE(SUM(CASE part.type WHEN 'object' THEN
          COALESCE(length(json_extract(part.value, '$.text')), 0) + COALESCE(length(json_extract(part.value, '$.args')), 0) + COALESCE(length(json_extract(part.value, '$.result')), 0)
        ELSE 0 END), 0) FROM json_each(body, '$.content') AS part)
      ELSE 0 END) AS chars,
    MAX(json_extract(body, '$.providerOptions.cursor.systemPromptFingerprint.model')) AS model
  FROM message WHERE body IS NOT NULL GROUP BY role`;

/** The keys and sizes of the next blobs. The size comes from the row's header, so the blob itself is not read. */
const GROK_KEYS = `SELECT key, octet_length(value) AS bytes FROM cursorDiskKV WHERE key > ? AND key < 'agentKv:blob;' ORDER BY key LIMIT 64`;
/** One query reads about this much, or one blob if it is larger: the longest the event loop is held. */
const GROK_SLICE_BYTES = 1 << 20;

/**
 * Grok Build: one database per session, with every message and no token counts. Tokens are estimated as for Cursor: what the
 * model wrote is output, and everything else it was given (instructions, the person's messages, tool results) is input, each
 * counted once. The session is placed on the day it was last updated. A database can be hundreds of megabytes and SQLite works
 * on this thread, so it is read a slice at a time with a turn of the event loop between slices.
 */
async function parseGrok(file: LogFile): Promise<ParsedFile> {
  const folder = path.dirname(file.path);
  const meta = (await fs.readFile(path.join(folder, 'meta.json'), 'utf8').then((text) => JSON.parse(text) as Record<string, unknown>).catch(() => null)) ?? {};
  let read = 0;
  let written = 0;
  let replies = 0;
  let model = 'unknown';
  let children: string[] = [];
  const { db, settled } = openReadOnly(file.path);
  try {
    const keys = db.prepare(GROK_KEYS);
    const messages = db.prepare(GROK_MESSAGES);
    let after = 'agentKv:blob:';
    for (;;) {
      let upTo = '';
      let size = 0;
      for (const next of keys.all(after) as Array<{ key: string; bytes: number | null }>) {
        const bytes = Number(next.bytes ?? 0);
        if (upTo && size + bytes > GROK_SLICE_BYTES) break;
        upTo = next.key;
        size += bytes;
      }
      if (!upTo) break;
      for (const group of messages.all(after, upTo) as Record<string, unknown>[]) {
        if (group.role === 'assistant') {
          written += num(group.chars);
          replies += num(group.messages);
        } else read += num(group.chars);
        if (typeof group.model === 'string' && group.model) model = group.model.slice(0, 120);
      }
      after = upTo;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const rootId = typeof meta.latestRootBlobIdHex === 'string' ? meta.latestRootBlobIdHex : '';
    if (rootId) {
      const root = db.prepare('SELECT value FROM cursorDiskKV WHERE key = ?').get(`agentKv:blob:${rootId}`) as { value?: unknown } | undefined;
      if (root?.value instanceof Uint8Array) children = subagentIds(root.value).map((id) => hashName(agentId(id)));
    }
    settled();
  } finally {
    db.close();
  }
  if (read + written === 0) return { rows: [], bytes: file.size, children };
  const day = dayOfMillis(meta.updatedAtMs) ?? dayOfMillis(meta.createdAtMs) ?? localDay(file.mtimeMs);
  const workspaces = Array.isArray(meta.workspacePaths) ? meta.workspacePaths : [];
  // The same id names a conversation or sub-agent in Cursor's transcripts, which is how one held by both is counted once.
  const name = path.basename(folder);
  const own = hashName(agentId(name));
  const row: ImportRow = {
    replyKey: null, day, agent: 'grok', model, project: folderName(workspaces[0]),
    session: own, own, child: name.startsWith('task-'),
    replies, input: tokensIn(read), output: tokensIn(written), cacheRead: 0, cacheWrite: 0,
  };
  return { rows: [row], bytes: file.size, children };
}

async function grokSessions(home: string): Promise<LogFile[]> {
  const root = path.join(home, '.grok', 'agent-host-daemon', 'sessions');
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  return databaseFiles(entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(root, entry.name, 'session.sqlite')));
}

/**
 * OpenCode: one row per session in its database, with cumulative token counts for the session. Its input figure leaves out what came
 * from the cache (as the OpenCode adapter reads it), so cache reads and writes are added to input, as Claude Code's counts are. The
 * session is placed on the day it was last updated, the only day the store keeps for it. Reasoning tokens are not in the figures.
 */
async function parseOpenCode(file: LogFile): Promise<{ rows: ImportRow[]; bytes: number }> {
  const rows: ImportRow[] = [];
  const { db, settled } = openReadOnly(file.path);
  try {
    const sessions = db.prepare('SELECT id, directory, model, time_updated, tokens_input, tokens_output, tokens_cache_read, tokens_cache_write FROM session_v2').all() as Record<string, unknown>[];
    for (const session of sessions) {
      const fresh = num(session.tokens_input);
      const output = num(session.tokens_output);
      const cacheRead = num(session.tokens_cache_read);
      const cacheWrite = num(session.tokens_cache_write);
      if (fresh + cacheRead + cacheWrite + output === 0) continue;
      const day = dayOfMillis(session.time_updated);
      if (!day) continue;
      rows.push({
        replyKey: null,
        day,
        agent: 'opencode',
        model: modelName(session.model),
        project: folderName(session.directory),
        session: typeof session.id === 'string' ? hashName(session.id) : hashName(file.path),
        replies: 0,
        input: fresh + cacheRead + cacheWrite,
        output,
        cacheRead,
        cacheWrite,
      });
    }
    settled();
  } finally {
    db.close();
  }
  return { rows, bytes: file.size };
}

/**
 * Antigravity: one row per conversation in its summary database. The store keeps no token counts in any column, so the rows are
 * sessions only, placed on the day each conversation last changed. A conversation with no readable time is left out.
 */
async function parseAntigravity(file: LogFile): Promise<{ rows: ImportRow[]; bytes: number }> {
  const rows: ImportRow[] = [];
  const { db, settled } = openReadOnly(file.path);
  try {
    const conversations = db.prepare('SELECT conversation_id, last_modified_time, workspace_uris FROM conversation_summaries').all() as Record<string, unknown>[];
    for (const conversation of conversations) {
      const at = storedTime(conversation.last_modified_time);
      if (at === null) continue;
      rows.push({
        replyKey: null,
        day: localDay(at),
        agent: 'antigravity',
        model: 'unknown',
        project: folderOfWorkspace(conversation.workspace_uris),
        session: typeof conversation.conversation_id === 'string' ? hashName(conversation.conversation_id) : hashName(file.path),
        replies: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      });
    }
    settled();
  } finally {
    db.close();
  }
  return { rows, bytes: file.size };
}

const jsonlUnder = (sub: string) => (name: string, full: string) => name.endsWith('.jsonl') && full.includes(sub);

export const SOURCES: readonly SourceDefinition[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    measure: 'tokens',
    folder: '.claude/projects',
    supported: true,
    sharedReplies: true,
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
    measure: 'estimate',
    folder: '.cursor/projects',
    supported: true,
    growing: 'file',
    find: (home) => {
      forgetCursorProjects();
      return walkFiles(path.join(home, '.cursor', 'projects'), jsonlUnder(`${path.sep}agent-transcripts${path.sep}`));
    },
    parse: parseCursor,
  },
  {
    id: 'grok',
    name: 'Grok Build',
    measure: 'estimate',
    folder: '.grok/agent-host-daemon/sessions',
    supported: true,
    growing: 'file',
    find: grokSessions,
    parse: parseGrok,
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
    measure: 'tokens',
    folder: '.local/share/opencode',
    supported: true,
    growing: 'session',
    find: (home) => databaseFiles([path.join(home, '.local', 'share', 'opencode', 'opencode.db')]),
    parse: parseOpenCode,
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    measure: 'activity',
    folder: '.gemini',
    supported: true,
    growing: 'session',
    find: (home) => databaseFiles([
      path.join(home, '.gemini', 'antigravity', 'conversation_summaries.db'),
      path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'),
    ]),
    parse: parseAntigravity,
  },
];

export const sourceById = (id: string): SourceDefinition | undefined => SOURCES.find((source) => source.id === id);

/** The absolute folder of a source, under the home folder that the tests can move. */
export const sourceFolder = (source: SourceDefinition, home = importHome()): string => path.join(home, source.folder);
