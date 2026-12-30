// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isLimit, isRetryable, parseList, verdictOf } from '../workflowPrompt';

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
