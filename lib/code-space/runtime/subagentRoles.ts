/**
 * The subagent roles, in one place (audit M-01, T-S3). The model may request only MODEL_SPAWN_ROLES through
 * spawn_subagent; the runner accepts every role in SUBAGENT_ROLES because internal callers use the others.
 * An unknown role is an error, never a silent fallback to explorer.
 */
export const SUBAGENT_ROLES = [
  'explorer',
  'critic',
  'docs-reader',
  'test-writer',
  'verifier',
  'planner',
  'implementer',
  'refactorer',
  'ui-reviewer',
  'security-reviewer',
  'integration-owner',
] as const;

export type SubagentRole = (typeof SUBAGENT_ROLES)[number];

/** The roles the model may ask for through spawn_subagent. */
export const MODEL_SPAWN_ROLES: readonly SubagentRole[] = ['explorer', 'critic', 'docs-reader', 'test-writer', 'verifier'];

/** Normalises a requested role name, or returns null when it is not a known role. */
export function parseSubagentRole(role: string): SubagentRole | null {
  const lower = role.trim().toLowerCase().replace(/\s+/g, '-');
  return (SUBAGENT_ROLES as readonly string[]).includes(lower) ? (lower as SubagentRole) : null;
}
