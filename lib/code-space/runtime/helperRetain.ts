import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatMessage } from '@/lib/agent/providers';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import type { SubagentRole } from './subagentRoles';

/** A finished helper kept so the main agent can go on with it after a restart. */
export interface SavedRetainedHelper {
  id: string;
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
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const storeRoot = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_helper-retain');
const folderOf = (runId: string) => path.join(storeRoot(), digest(runId));
const fileOf = (runId: string, id: string) => path.join(folderOf(runId), `${digest(id)}.json`);

function canPersist(): boolean {
  return !(process.env.VITEST && !process.env.CODOPTIC_STATE_DIR);
}

export function persistRetainedHelper(runId: string, helper: SavedRetainedHelper): void {
  if (!canPersist()) return;
  try {
    mkdirSync(folderOf(runId), { recursive: true });
    writeFileSync(fileOf(runId, helper.id), JSON.stringify(helper));
  } catch {
    // The helper can still be continued while this process holds it.
  }
}

export function loadRetainedHelpers(runId: string): SavedRetainedHelper[] {
  if (!canPersist()) return [];
  try {
    return readdirSync(folderOf(runId)).flatMap((name) => {
      if (!name.endsWith('.json')) return [];
      try {
        const saved = JSON.parse(readFileSync(path.join(folderOf(runId), name), 'utf8')) as SavedRetainedHelper;
        return typeof saved.id === 'string' && Array.isArray(saved.thread) ? [saved] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}
