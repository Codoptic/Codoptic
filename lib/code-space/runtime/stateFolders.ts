import os from 'node:os';
import path from 'node:path';

/**
 * Where Codoptic keeps its own state (trust, approvals, goals, improve measures). Set by CODOPTIC_STATE_DIR, or the default
 * ~/.codoptic. The shell sandbox and the edit tools both refuse writes here, so the agent cannot change its own measures or trust.
 */
export function configuredStateDirs(): string[] {
  const dir = process.env.CODOPTIC_STATE_DIR?.trim();
  return dir ? [path.resolve(dir)] : [];
}

/** The state folders the edit tools must never write, whichever is in use: the default one always, and the configured one too. */
export function stateFolderRoots(): string[] {
  return [path.resolve(os.homedir(), '.codoptic'), ...configuredStateDirs()];
}
