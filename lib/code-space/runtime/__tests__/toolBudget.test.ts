import { describe, expect, it } from 'vitest';
import { ToolBudget, isMutatingTool, isReadOnlyTool } from '../toolBudget';

describe('ToolBudget', () => {
  it('treats read/explore tools as free and mutating tools as costly', () => {
    expect(isReadOnlyTool('read_file')).toBe(true);
    expect(isReadOnlyTool('search_text')).toBe(true);
    expect(isReadOnlyTool('git_diff')).toBe(true);
    expect(isReadOnlyTool('git_blame')).toBe(true);
    expect(isReadOnlyTool('git_log')).toBe(true);
    expect(isReadOnlyTool('git_show')).toBe(true);
    expect(isReadOnlyTool('worktree_list')).toBe(true);
    expect(isReadOnlyTool('knowledge_graph')).toBe(true);
    expect(isReadOnlyTool('research_web')).toBe(true);
    expect(isReadOnlyTool('harness_context')).toBe(true);
    expect(isReadOnlyTool('scan_code_quality')).toBe(true);
    expect(isReadOnlyTool('run_validation_matrix')).toBe(false);
    expect(isReadOnlyTool('edit_file')).toBe(false);
    expect(isReadOnlyTool('edit_notebook')).toBe(false);
    expect(isReadOnlyTool('run_command')).toBe(false);
  });

  it('does not charge the journal, a helper note, or a claimed task as a project change', () => {
    expect(isMutatingTool('loop_journal')).toBe(false);
    expect(isMutatingTool('tell_main')).toBe(false);
    expect(isMutatingTool('todo_claim')).toBe(false);
    const budget = new ToolBudget(2, 100);
    for (let i = 0; i < 20; i += 1) {
      budget.charge('loop_journal');
      budget.charge('tell_main');
      budget.charge('todo_claim');
    }
    expect(budget.mutationsUsed).toBe(0);
    expect(budget.mutationBudgetExhausted()).toBe(false);
    expect(budget.refusal('edit_file')).toBeUndefined();
  });

  it('never exhausts the mutation budget from read-only calls', () => {
    const budget = new ToolBudget(2, 100);
    for (let i = 0; i < 50; i += 1) budget.charge('read_file');
    expect(budget.mutationsUsed).toBe(0);
    expect(budget.mutationBudgetExhausted()).toBe(false);
  });

  it('charges mutating tools against the mutation budget', () => {
    const budget = new ToolBudget(2, 100);
    budget.charge('edit_file');
    expect(budget.mutationBudgetExhausted()).toBe(false);
    budget.charge('create_files');
    expect(budget.mutationsUsed).toBe(2);
    expect(budget.mutationBudgetExhausted()).toBe(true);
    expect(budget.refusal('edit_file')).toMatch(/Mutation budget exhausted \(2\/2\)/);
  });

  // Re-bench cmp6-end: test runs were charged as changes, so a helper that had checked its work could not fix it.
  it('counts commands apart from changes, with their own limit', () => {
    const budget = new ToolBudget(2, 100);
    for (let i = 0; i < 3; i += 1) budget.charge('run_command');
    expect(budget.mutationsUsed).toBe(0);
    expect(budget.refusal('edit_file')).toBeUndefined();
    expect(budget.refusal('run_command')).toBeUndefined();
    budget.charge('run_command');
    expect(budget.refusal('run_command')).toMatch(/Command budget exhausted \(4\/4\)/);
    expect(budget.refusal('edit_file')).toBeUndefined();
    expect(budget.refusal('read_file')).toBeUndefined();
  });

  it('enforces a hard turn cap independent of tool cost', () => {
    const budget = new ToolBudget(100, 3);
    budget.recordTurn();
    budget.recordTurn();
    expect(budget.turnsExhausted()).toBe(false);
    budget.recordTurn();
    expect(budget.turnsExhausted()).toBe(true);
    expect(budget.exhausted()).toBe(true);
  });

  it('flags nearExhaustion before the limit so the loop can converge', () => {
    const budget = new ToolBudget(2, 10);
    expect(budget.nearExhaustion()).toBe(false);
    budget.charge('edit_file');
    expect(budget.nearExhaustion()).toBe(true);
  });
});
