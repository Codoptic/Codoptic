import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatMessage } from '@/lib/agent/providers';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import type { SubagentRole } from './subagentRoles';

/**
 * A finished helper kept so the main agent can go on with it after a restart, and in the conversation's next message. It is
 * saved under the conversation (or the run, for a run without one): each message is a new run, and it used to be lost there.
 */
export interface SavedRetainedHelper {
  id: string;
  /** The run it last worked in. A later run gives it no more access than that run itself has. */
  runId?: string;
  role: SubagentRole;
  owner: string;
  readOnly: boolean;
  ownedFiles?: string[];
  toolNames: string[];
  root: string;
  autonomy: AutonomyLevel;
  writeAllowlist?: string[];
  ownership?: { allowedPaths: string[]; forbiddenPaths: string[] };
  verdictEvidence?: { minChecks: number };
  model: string;
  readFiles: string[];
  readHashes: Array<[string, string]>;
  thread: ChatMessage[];
  /**
   * 'running' while the helper works: its conversation is saved after each turn, so a restart can carry it on. Unset or 'ended'
   * once it has finished and is kept for the next message.
   */
  status?: 'running' | 'ended';
  /** The subtask it is working on (the latest one it was given). */
  task?: string;
  /** Every file changed so far, by all its attempts, so a continued or resumed helper still names them. */
  changedFiles?: string[];
  /** Assistant turns so far, shown to the lead when the helper is resumed or reported as cut off. */
  turns?: number;
  startedAt?: number;
  /** An isolated helper's own folder. Such a helper is not resumed: its folder holds the only copy of its work. */
  isolation?: { id: string; path: string; startCommit?: string };
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const storeRoot = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_helper-retain');
const folderOf = (runId: string) => path.join(storeRoot(), digest(runId));
const fileOf = (runId: string, id: string) => path.join(folderOf(runId), `${digest(id)}.json`);

function canPersist(): boolean {
  return !(process.env.VITEST && !process.env.CODOPTIC_STATE_DIR);
}

/** The newest helpers a conversation keeps. Older ones are deleted when it is next opened by a run. */
const KEPT_HELPERS = 100;
/** Characters of saved conversations read when a run starts, newest first. */
const KEPT_CHARS = 50_000_000;

/** Where a run's helpers are kept: its conversation when it has one, so the next message finds them. */
export const helperHome = (runId: string, sessionId?: string): string => (sessionId ? `session:${sessionId}` : runId);

/** Writes a file whole or not at all: a temporary file, then a rename, so a crash mid-write leaves the last good copy. */
export function writeFileAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

export function persistRetainedHelper(home: string, helper: SavedRetainedHelper): void {
  if (!canPersist()) return;
  try {
    writeFileAtomic(fileOf(home, helper.id), JSON.stringify(helper));
  } catch {
    // The helper can still be continued while this process holds it.
  }
}

/** The file a helper's conversation is kept in, for a checkpoint writer that must know where to write. */
export const retainedFileOf = (home: string, id: string): string => fileOf(home, id);

/** Removes a helper's kept file, for an isolated helper whose folder is its only record once it ends. */
export function removeRetainedHelper(home: string, id: string): void {
  if (!canPersist()) return;
  rmSync(fileOf(home, id), { force: true });
}

/** The kept helpers, oldest first. */
export function loadRetainedHelpers(home: string): SavedRetainedHelper[] {
  if (!canPersist()) return [];
  let files: Array<{ file: string; at: number; size: number }>;
  try {
    files = readdirSync(folderOf(home)).filter((name) => name.endsWith('.json')).map((name) => {
      const file = path.join(folderOf(home), name);
      const { mtimeMs, size } = statSync(file);
      return { file, at: mtimeMs, size };
    }).sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
  const found: SavedRetainedHelper[] = [];
  let total = 0;
  for (const [index, { file, size }] of files.entries()) {
    total += size;
    try {
      if (index >= KEPT_HELPERS || total > KEPT_CHARS) {
        rmSync(file, { force: true });
        continue;
      }
      const saved = JSON.parse(readFileSync(file, 'utf8')) as SavedRetainedHelper;
      if (typeof saved.id === 'string' && Array.isArray(saved.thread)) found.unshift(saved);
    } catch {
      // One unreadable file does not lose the others.
    }
  }
  return found;
}

/** Called when conversations are deleted: what their helpers read and said goes with them. */
export function removeRetainedHelpersOf(sessionIds: readonly string[]): void {
  if (!canPersist()) return;
  for (const id of sessionIds) rmSync(folderOf(helperHome('', id)), { recursive: true, force: true });
}

/** Whether helpers are written to disk in this process (tests write nothing unless CODOPTIC_STATE_DIR names a temporary folder). */
export const helperPersistenceOn = canPersist;
