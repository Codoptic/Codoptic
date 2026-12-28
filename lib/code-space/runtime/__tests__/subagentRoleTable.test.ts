import { describe, expect, it } from 'vitest';
import { MODEL_SPAWN_ROLES, ROLE_DEFINITIONS, SUBAGENT_ROLES, parseSubagentRole } from '../subagentRoles';

// Audit M-01 and Phase 4: the role table must keep the behaviour the runner had when the roles were hard-coded.

describe('the subagent role table (Phase 4)', () => {
  it('keeps the read-only roles, the spawnable roles and the write tools of each role', () => {
    expect(SUBAGENT_ROLES.filter((role) => ROLE_DEFINITIONS[role].readOnly)).toEqual([
      'explorer', 'critic', 'docs-reader', 'planner', 'refactorer', 'ui-reviewer', 'security-reviewer', 'integration-owner',
    ]);
    expect(MODEL_SPAWN_ROLES).toEqual(['explorer', 'critic', 'docs-reader', 'test-writer', 'verifier']);
    expect(ROLE_DEFINITIONS['test-writer'].writeTools).toEqual(['edit_file', 'edit_notebook', 'create_files', 'run_command']);
    expect(ROLE_DEFINITIONS.verifier.writeTools).toEqual(['run_command']);
    expect(ROLE_DEFINITIONS.critic.criticVerdict).toBe(true);
  });

  it('keeps the model lane each role had', () => {
    expect(ROLE_DEFINITIONS.critic.lane).toBe('critic');
    expect(ROLE_DEFINITIONS.planner.lane).toBe('plan');
    expect(ROLE_DEFINITIONS.explorer.lane).toBe('explore');
    expect(ROLE_DEFINITIONS['test-writer'].lane).toBe('explore');
    expect(ROLE_DEFINITIONS.implementer.lane).toBe('implement');
  });

  it('refuses an unknown role rather than falling back', () => {
    expect(parseSubagentRole('root')).toBeNull();
    expect(parseSubagentRole(' Test Writer ')).toBe('test-writer');
  });
});
