// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { classifyVerdict, isLimit, isRetryable, parseList, verdictOf } from '../workflowPrompt';

describe('reading a small model reply', () => {
  it('reads a verdict that has words around it, and refuses one that says FAIL', () => {
    expect(verdictOf('PASS\nIt holds.')).toMatchObject({ pass: true });
    expect(verdictOf('**Verdict: PASS**\nAll findings name a line.')).toMatchObject({ pass: true });
    expect(verdictOf('Verdict: FAIL\nNo line given.')).toMatchObject({ pass: false, reason: 'No line given.' });
    expect(verdictOf('I think it is fine.')).toMatchObject({ pass: false });
    expect(verdictOf('PASS but FAIL on the second file')).toMatchObject({ pass: false });
  });

  it('reads a JSON list with words around it, an empty list, and refuses a reply with no list', () => {
    expect(parseList('Sure! Here it is: ["a.ts", "b.ts"] hope that helps')).toEqual(['a.ts', 'b.ts']);
    expect(parseList('```json\n[]\n```')).toEqual([]);
    expect(parseList('no list here')).toBeNull();
  });

  it('classifies a limit or a dropped connection for retry, and a limit for pausing', () => {
    expect(isRetryable('Failed: 429 Too Many Requests')).toBe(true);
    expect(isLimit('Failed: 429 Too Many Requests')).toBe(true);
    expect(isRetryable('Failed: socket hang up')).toBe(true);
    expect(isLimit('Failed: socket hang up')).toBe(false);
    expect(isRetryable('Failed: the file is not valid')).toBe(false);
  });
});

describe('the verdict of a review: decided by the verdict line', () => {
  // Honest passes. A reason after the verdict may mention failing or not passing; that does not change the verdict.
  it.each([
    'PASS',
    'PASS\nIt holds.',
    '**PASS**',
    '`PASS`',
    '## PASS\nfine',
    'pass',
    'PASS: looks right',
    'Verdict: PASS',
    'Result: PASS, backed by src/auth.ts:12.',
    '**Verdict: PASS**\nAll findings name a line.',
    'Before the fix it failed, now it passes.\nPASS',
    'PASS. Nothing failed.',
    'PASS\nThe old code did not pass the empty list; the new one does.',
    'PASS: all 14 tests pass, none fail.',
    'PASS\nIt cannot fail on an empty name any more.',
    '**PASS**\nI could not find any case that does not pass.',
    'PASS, nothing failed in the run.',
    'PASS - the check does not fail on empty input.',
    'PASS\nNo case fails.',
    'PASS: no test fails after the change.',
    'PASS\nThe review found nothing that would not pass CI.',
    'Verdict: PASS\nFAILED runs were from before the fix.',
    'PASS\nBefore the fix the test failed; now it does not fail.',
    'PASS; the earlier FAIL is fixed.',
    'PASS\nNot one finding is missing a line.',
    'It does not pass.\nPASS',
  ])('reads %j as a pass', (reply) => {
    expect(classifyVerdict(reply).verdict).toBe('pass');
    expect(verdictOf(reply).pass).toBe(true);
  });

  // A FAIL verdict line, a FAIL line anywhere, or a pass denied before any verdict line: a failure.
  it.each([
    'FAIL\nNo line numbers are given.',
    'Verdict: FAIL\nNo line given.',
    'PASS\nFAIL on the second file',
    'Reviewer note: it would pass CI\nFAIL',
    'FAIL: the export is missing\nPASS',
    'The change does not pass review.',
    'This should not pass.',
    'Not a PASS: the export is missing.',
    'I could not pass this.',
    'It fails to pass the check.',
  ])('reads %j as a failure', (reply) => {
    expect(classifyVerdict(reply).verdict).toBe('fail');
    expect(verdictOf(reply).pass).toBe(false);
  });

  // No verdict line and nothing denied: asked once more. These never pass on their own.
  it.each(['I think it is fine.', 'Looks good to me', 'PASS but FAIL on the second file', 'PASS is not possible here, the file is missing.', ''])('reads %j as unclear, which does not pass', (reply) => {
    expect(classifyVerdict(reply).verdict).toBe('unclear');
    expect(verdictOf(reply).pass).toBe(false);
  });

  it('keeps the reason the reviewer gave, and says so when there is none', () => {
    expect(verdictOf('FAIL\nNo line given.').reason).toBe('No line given.');
    expect(verdictOf('PASS').reason).toBe('PASS');
  });
});
