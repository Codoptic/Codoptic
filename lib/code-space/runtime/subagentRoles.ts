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

export type RoleLane = 'critic' | 'plan' | 'explore' | 'implement';

/**
 * One row per role (audit M-01, T-S3). Everything the runner knows about a role is here: its brief, whether it is
 * read-only by default, the mutating tools it gets when it is not, the model lane it runs on, whether the model may
 * request it, and whether it holds the critic's verdict tool.
 */
export interface RoleDefinition {
  brief: string;
  readOnly: boolean;
  writeTools: readonly string[];
  lane: RoleLane;
  spawnable: boolean;
  criticVerdict?: boolean;
  /** A read-only role that may still run commands, with the project held read-only by the operating system (see readOnlyShell). */
  readOnlyShell?: boolean;
}

export const ROLE_DEFINITIONS: Record<SubagentRole, RoleDefinition> = {
  explorer: {
    brief: 'Investigate the repository and report concrete findings (files, symbols, call sites). Your helper role is advisory and must not edit files; the parent implementation run may still apply changes later.',
    readOnly: true, writeTools: [], lane: 'explore', spawnable: true,
  },
  critic: {
    brief: 'Critically review the current changes/approach and report risks, gaps, and concrete improvement suggestions. Do not edit anything.',
    readOnly: true, writeTools: [], lane: 'critic', spawnable: true, criticVerdict: true, readOnlyShell: true,
  },
  'docs-reader': {
    brief: 'Read documentation, READMEs, and comments and report the conventions and constraints that apply. Your helper role is advisory and must not edit files; the parent implementation run may still apply changes later.',
    readOnly: true, writeTools: [], lane: 'explore', spawnable: true,
  },
  'test-writer': {
    brief: 'Write focused, runnable test scripts under the .agent/tests/ folder for the changes, run them, and report results honestly. Do not modify source files.',
    readOnly: false, writeTools: ['edit_file', 'edit_notebook', 'create_files', 'run_command'], lane: 'explore', spawnable: true,
  },
  verifier: {
    brief: 'Verify the changes by running validation commands when available and inspecting output. Report exact failures. Do not modify source files.',
    readOnly: false, writeTools: ['run_command'], lane: 'implement', spawnable: true,
  },
  planner: {
    brief: 'Decompose large work into clear implementation packages, dependencies, risks, and validation gates. Do not edit anything.',
    readOnly: true, writeTools: [], lane: 'plan', spawnable: false,
  },
  implementer: {
    brief: 'Implement a tightly scoped package only when explicitly allowed tools include edit_file. Report every changed file and validation needed.',
    readOnly: false, writeTools: ['edit_file', 'edit_notebook', 'create_files', 'run_command'], lane: 'implement', spawnable: false,
  },
  refactorer: {
    brief: 'Analyze refactor blast radius, call sites, imports, and compatibility risks. Do not edit anything unless explicitly allowed.',
    readOnly: true, writeTools: [], lane: 'implement', spawnable: false,
  },
  'ui-reviewer': {
    brief: 'Review frontend/browser impact, preview scenarios, responsive risks, and screenshot requirements. Do not edit anything.',
    readOnly: true, writeTools: [], lane: 'implement', spawnable: false,
  },
  'security-reviewer': {
    brief: 'Review permissions, sandboxing, terminal commands, secrets, network access, and destructive-action risks. Do not edit anything.',
    readOnly: true, writeTools: [], lane: 'implement', spawnable: false,
  },
  'integration-owner': {
    brief: 'Reconcile cross-package integration risks, ordering, shared contracts, and final verification gates. Do not edit anything.',
    readOnly: true, writeTools: [], lane: 'implement', spawnable: false,
  },
};

export function roleDefinition(role: SubagentRole): RoleDefinition {
  return ROLE_DEFINITIONS[role];
}

/** The roles the model may ask for through spawn_subagent, derived from the table. */
export const MODEL_SPAWN_ROLES: readonly SubagentRole[] = SUBAGENT_ROLES.filter((role) => ROLE_DEFINITIONS[role].spawnable);

/** Normalises a requested role name, or returns null when it is not a known role. */
export function parseSubagentRole(role: string): SubagentRole | null {
  const lower = role.trim().toLowerCase().replace(/\s+/g, '-');
  return (SUBAGENT_ROLES as readonly string[]).includes(lower) ? (lower as SubagentRole) : null;
}
