import { describe, expect, it } from 'vitest';
import { plainWords } from '../plainWords';

const FALLBACK = 'Tic could not finish that. Try again in a moment.';

describe('plainWords', () => {
  it('keeps a short, plain sentence Tic wrote itself', () => {
    expect(plainWords('Say something first.', FALLBACK)).toBe('Say something first.');
    expect(plainWords('Give two to four different choices.', FALLBACK)).toBe('Give two to four different choices.');
  });

  it('replaces a raw error code with the fallback', () => {
    expect(plainWords('connect ECONNREFUSED 127.0.0.1:11434', FALLBACK)).toBe(FALLBACK);
    expect(plainWords('Error: fetch failed', FALLBACK)).toBe(FALLBACK);
    expect(plainWords('HTTP 503 from the provider', FALLBACK)).toBe(FALLBACK);
  });

  it('never passes a stack trace or a multi-line dump through', () => {
    expect(plainWords('TypeError: x is undefined\n    at run (/Users/me/app/lib/x.ts:3:4)', FALLBACK)).toBe(FALLBACK);
  });

  it('never passes a JSON body or a file path through', () => {
    expect(plainWords('{"code":"EPERM"}', FALLBACK)).toBe(FALLBACK);
    expect(plainWords('Cannot read /Users/me/.codoptic/state.json', FALLBACK)).toBe(FALLBACK);
  });

  it('uses the fallback for anything that is not text or is very long', () => {
    expect(plainWords(undefined, FALLBACK)).toBe(FALLBACK);
    expect(plainWords(new Error('boom'), FALLBACK)).toBe(FALLBACK);
    expect(plainWords('a'.repeat(260), FALLBACK)).toBe(FALLBACK);
    expect(plainWords('   ', FALLBACK)).toBe(FALLBACK);
  });
});
