import { describe, expect, it } from 'vitest';
import { isAskTool, isEditTool, toolFailure } from './classify';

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
