// @vitest-environment node
/** Many steps of one kind are one line with a count, not one line each. */
import { describe, expect, it } from 'vitest';
import { groupLabel, groupSteps } from '../stepGroups';

const writes = (count: number, failed = 0) => Array.from({ length: count }, (_, index) => ({
  id: `w${index}`,
  tool: 'file_write',
  status: (index < failed ? 'failed' : 'done') as 'failed' | 'done',
}));

describe('steps in a row are grouped', () => {
  it('34 file writes are one line with the count', () => {
    const groups = groupSteps(writes(34));
    expect(groups).toHaveLength(1);
    expect(groupLabel(groups[0]!)).toBe('File write, 34 times');
  });

  it('failed writes are counted in the same line', () => {
    const groups = groupSteps(writes(34, 2));
    expect(groupLabel(groups[0]!)).toBe('File write, 34 times, 2 did not work');
    expect(groups[0]!.status).toBe('failed');
  });

  it('a single step reads as it always did, and different tools stay separate', () => {
    const groups = groupSteps([...writes(1), { id: 'r', tool: 'file_read', status: 'done' }]);
    expect(groups).toHaveLength(2);
    expect(groupLabel(groups[0]!)).toBe('File write, done');
  });
});
