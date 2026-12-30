/**
 * Where the engine keeps what it needs about a document it wrote: the model (for changing one page later) and the
 * record of page looks. They live in a state folder, never beside the file, so the folder a person chose holds only
 * their document. The state folder can be moved with CODOPTIC_DOCUMENT_STATE.
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type SidecarKind = 'model' | 'looks';

export function stateRoot(): string {
  return process.env.CODOPTIC_DOCUMENT_STATE ?? path.join(os.homedir(), 'Library', 'Application Support', 'Codoptic', 'documents');
}

/** The state file for one document, named by a hash of its full path, so two files with one name do not share it. */
export function sidecarPath(file: string, kind: SidecarKind): string {
  const key = createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 32);
  const root = stateRoot();
  mkdirSync(root, { recursive: true });
  return path.join(root, `${key}.${kind}.json`);
}
