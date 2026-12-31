// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { JobBody } from '../../api';

describe('the job body', () => {
  it('accepts a clip of a shot, with an optional format', () => {
    expect(JobBody.safeParse({ kind: 'clip', shot: 'abc123' }).success).toBe(true);
    expect(JobBody.safeParse({ kind: 'clip', shot: 'abc123', format: '9:16' }).success).toBe(true);
  });
  it('refuses a clip with no shot', () => {
    expect(JobBody.safeParse({ kind: 'clip' }).success).toBe(false);
  });
});
