import { describe, expect, it } from 'vitest';
import { parseReviewCommand } from '@/lib/code-space/client/reviewCommand';

describe('parseReviewCommand', () => {
  it('reads the three things that can be reviewed', () => {
    expect(parseReviewCommand('/review')).toEqual({ kind: 'uncommitted' });
    expect(parseReviewCommand('  /review feature/pay ')).toEqual({ kind: 'branch', branch: 'feature/pay' });
    expect(parseReviewCommand('/review #42')).toEqual({ kind: 'pull_request', number: 42 });
    expect(parseReviewCommand('/code-review')).toEqual({ kind: 'uncommitted' });
    expect(parseReviewCommand('/code-review feature/pay')).toEqual({ kind: 'branch', branch: 'feature/pay' });
    expect(parseReviewCommand('/code-review 42')).toEqual({ kind: 'pull_request', number: 42 });
    expect(parseReviewCommand('/security-review')).toEqual({ kind: 'uncommitted', focus: 'security' });
    expect(parseReviewCommand('/security-review #9')).toEqual({ kind: 'pull_request', number: 9, focus: 'security' });
    expect(parseReviewCommand('/review stacked --base feature')).toEqual({ kind: 'branch', branch: 'stacked', base: 'feature' });
    expect(parseReviewCommand('/code-review stacked --base feature')).toEqual({ kind: 'branch', branch: 'stacked', base: 'feature' });
    expect(parseReviewCommand('/code-review --stack stacked --base feature')).toEqual({ kind: 'branch', branch: 'stacked', base: 'feature' });
  });

  it('leaves a sentence, and other commands, for the agent', () => {
    expect(parseReviewCommand('/review the login code please')).toBeNull();
    expect(parseReviewCommand('/reviewer')).toBeNull();
    expect(parseReviewCommand('please /review')).toBeNull();
    expect(parseReviewCommand('/review --base feature')).toBeNull();
    expect(parseReviewCommand('/review #7 --base main')).toBeNull();
    expect(parseReviewCommand('/code-review --stack stacked')).toBeNull();
  });
});

