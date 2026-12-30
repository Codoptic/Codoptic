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
 * The documents state folder. CODOPTIC_STATE_DIR when a script or test sets it; otherwise the app's default folder,
 * but only inside the Next.js server (NEXT_RUNTIME is replaced with 'nodejs' by the build, and instrumentation.ts
 * checks the same mark). Any other process gets an error that names the variable, so a script cannot write into
 * the owner's home folder by accident (30 Dec 2026, about 90 files; 31 Dec 2026, 21 files from a one-off script).
 */
export function stateRoot(): string {
  const configured = process.env.CODOPTIC_STATE_DIR;
  if (configured) return path.join(configured, 'documents');
  if (process.env.NEXT_RUNTIME !== 'nodejs') {
    throw new Error('The document engine needs a state folder: set CODOPTIC_STATE_DIR to a temporary folder (only the Codoptic server uses ~/.codoptic by default).');
  }
  return path.join(os.homedir(), '.codoptic', 'documents');
}

const keyOf = (file: string): string => createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 32);

/** The state file for one document, named by a hash of its full path, so two files with one name do not share it. */
export function sidecarPath(file: string, kind: SidecarKind): string {
  const root = stateRoot();
  mkdirSync(root, { recursive: true });
  return path.join(root, `${keyOf(file)}.${kind}.json`);
}

/**
 * The folder for the pictures and drafts of one document, in the state folder and never beside the file. A look and
 * a change write here, so the folder a person chose ends up with the finished file alone.
 */
export function previewFolder(file: string): string {
  const dir = path.join(stateRoot(), 'previews', keyOf(file));
  mkdirSync(dir, { recursive: true });
  return dir;
}
