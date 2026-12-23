import { describe, expect, it } from 'vitest';
import { parseReviewCommand } from '@/lib/code-space/client/reviewCommand';

describe('parseReviewCommand', () => {
  it('reads the three things that can be reviewed', () => {
    expect(parseReviewCommand('/review')).toEqual({ kind: 'uncommitted' });
    expect(parseReviewCommand('  /review feature/pay ')).toEqual({ kind: 'branch', branch: 'feature/pay' });
    expect(parseReviewCommand('/review #42')).toEqual({ kind: 'pull_request', number: 42 });
  });

  it('leaves a sentence, and other commands, for the agent', () => {
    expect(parseReviewCommand('/review the login code please')).toBeNull();
    expect(parseReviewCommand('/reviewer')).toBeNull();
    expect(parseReviewCommand('please /review')).toBeNull();
  });
});
