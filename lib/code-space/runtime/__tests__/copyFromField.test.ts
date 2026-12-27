import { describe, expect, it } from 'vitest';
import { AgentRuntimeRequestSchema } from '../run/schemas';

// The run request takes the branch its own copy starts from as an optional field, beside the flag that asks for a copy.
const base = { sessionId: 's1', projectRoot: '/work/demo', projectName: 'demo', messages: [{ role: 'user', content: 'Add a test' }] };

describe('the run request field for a stacked copy', () => {
  it('takes a branch name, and leaves it out when none is given', () => {
    expect(AgentRuntimeRequestSchema.parse({ ...base, ownCopy: true, copyFrom: 'feature/a' })).toMatchObject({ copyFrom: 'feature/a' });
    expect(AgentRuntimeRequestSchema.parse({ ...base, ownCopy: true }).copyFrom).toBeUndefined();
  });

  it('refuses an empty branch name', () => {
    expect(AgentRuntimeRequestSchema.safeParse({ ...base, ownCopy: true, copyFrom: '   ' }).success).toBe(false);
  });
});
