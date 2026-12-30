/**
 * Where the engine keeps what it needs about a document it wrote: the model (for changing one page later) and the
 * record of page looks. They live in the Codoptic state folder, in a `documents` subfolder, never beside the file, so the
 * folder a person chose holds only their document. The state folder is CODOPTIC_STATE_DIR, else ~/.codoptic, the same
 * rule as the rest of the app (lib/research/store.ts).
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type SidecarKind = 'model' | 'looks';

const within = (child: string, parent: string) => child === parent || child.startsWith(parent + path.sep);

/**
 * The documents state folder. Under test it must never be inside the real home folder: a test that forgets to set
 * CODOPTIC_STATE_DIR fails here instead of writing into the owner's files (this happened on 30 Dec 2026, about 90 files).
 */
export function stateRoot(): string {
  const base = process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
  const root = path.join(base, 'documents');
  if (process.env.VITEST && within(path.resolve(root), path.resolve(os.homedir())) && !within(path.resolve(root), path.resolve(os.tmpdir()))) {
    throw new Error(`A test would write document state into the real home folder (${root}). Set CODOPTIC_STATE_DIR to a temporary folder.`);
  }
  return root;
}

/** The state file for one document, named by a hash of its full path, so two files with one name do not share it. */
export function sidecarPath(file: string, kind: SidecarKind): string {
  const key = createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 32);
  const root = stateRoot();
  mkdirSync(root, { recursive: true });
  return path.join(root, `${key}.${kind}.json`);
}
