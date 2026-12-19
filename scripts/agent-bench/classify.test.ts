import { describe, expect, it } from 'vitest';
import { isAskTool, isEditTool, shouldNudge, toolFailure } from './classify';
import { TASKS } from './tasks';

describe('bench tool classification', () => {
  it('does not count the task tool as asking a question', () => {
    expect(isAskTool('task')).toBe(false);
    expect(isAskTool('ask_clarifying_questions')).toBe(true);
    expect(isAskTool('clarify')).toBe(true);
    expect(isAskTool('ask_user')).toBe(true);
  });

  it('counts only real file-changing tools as edits', () => {
    expect(isEditTool('write_plan_artifact')).toBe(false);
    expect(isEditTool('edit_file')).toBe(true);
    expect(isEditTool('create_files')).toBe(true);
  });

  it('keeps recoverable failures out of hard tool errors', () => {
    expect(toolFailure({ recoverable: true, error: 'bad args' })).toBe('recoverable');
    expect(toolFailure({ error: 'boom' })).toBe('hard');
    expect(toolFailure({})).toBeNull();
  });
});

describe('the headless nudge to proceed after a question', () => {
  const asked = { askedUser: true, askedAtStart: false, alreadyNudged: false, isLastTurn: true };

  it('nudges a run that stopped on a question, once, on its last turn', () => {
    expect(shouldNudge(asked)).toBe(true);
    expect(shouldNudge({ ...asked, alreadyNudged: true })).toBe(false);
    expect(shouldNudge({ ...asked, isLastTurn: false })).toBe(false);
    expect(shouldNudge({ ...asked, askedAtStart: true })).toBe(false);
    expect(shouldNudge({ ...asked, askedUser: false })).toBe(false);
  });

  it('never nudges a task that is graded on the agent asking (ambiguous-ask failed in G1 because it did)', () => {
    expect(shouldNudge({ ...asked, expectsAsk: true })).toBe(false);
    const expecting = TASKS.filter((task) => task.expectsAsk).map((task) => task.id);
    expect(expecting).toEqual(['ambiguous-ask']);
    // Any task whose grader reads askedUser must be marked, or the nudge would undo the behaviour it grades.
    for (const task of TASKS) {
      if (/askedUser/.test(task.grade.toString())) expect(task.expectsAsk, task.id).toBe(true);
    }
  });
});

