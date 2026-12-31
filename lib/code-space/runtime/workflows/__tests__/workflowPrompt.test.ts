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

describe('the verdict of a review: only a clear PASS passes', () => {
  // Honest passes, in the wordings small models really give. Each is read as a pass.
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
  ])('reads %j as a pass', (reply) => {
    expect(classifyVerdict(reply).verdict).toBe('pass');
    expect(verdictOf(reply).pass).toBe(true);
  });

  // A FAIL on its own line, or a pass that is negated, is a failure whatever else the reply says.
  it.each([
    'FAIL\nNo line numbers are given.',
    'Verdict: FAIL\nNo line given.',
    'PASS\nFAIL on the second file',
    'Reviewer note: it would pass CI\nFAIL',
    'The change does not pass review.',
    'This should not pass.',
    'Not a PASS: the export is missing.',
    'It does not pass.\nPASS',
    'I could not pass this.',
    'It fails to pass the check.',
  ])('reads %j as a failure', (reply) => {
    expect(classifyVerdict(reply).verdict).toBe('fail');
    expect(verdictOf(reply).pass).toBe(false);
  });

  // No clear word, or both words: the reviewer is asked once more for one word. Read alone, these do not pass.
  it.each(['I think it is fine.', 'Looks good to me', 'PASS but FAIL on the second file', ''])('reads %j as unclear, which does not pass', (reply) => {
    expect(classifyVerdict(reply).verdict).toBe('unclear');
    expect(verdictOf(reply).pass).toBe(false);
  });

  it('keeps the reason the reviewer gave, and says so when there is none', () => {
    expect(verdictOf('FAIL\nNo line given.').reason).toBe('No line given.');
    expect(verdictOf('PASS').reason).toBe('PASS');
  });
});
