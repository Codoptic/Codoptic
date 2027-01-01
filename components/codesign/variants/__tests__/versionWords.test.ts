import { describe, expect, it } from 'vitest';
import { startWords, statusWord, timeWords, versionActions } from '../versionWords';

describe('the words on the versions panel', () => {
  it('gives the count and Stop, and a time only from measured runs', () => {
    expect(startWords(3, [])).toBe('3 versions, Stop any time');
    expect(startWords(3, [240_000, 240_000])).toBe('3 versions, about 12 min, Stop any time');
    expect(timeWords([60_000], 2)).toBe(', about 2 min');
  });

  it('names each state in plain words', () => {
    expect(['waiting', 'running', 'done', 'stopped', 'failed'].map((s) => statusWord(s as never))).toEqual(['Waiting', 'Making', 'Ready', 'Stopped', 'Did not finish']);
  });

  it('offers Keep only for a ready version, and Go on only for one that stopped or did not finish', () => {
    const base = { n: 1, name: 'Bold type' };
    expect(versionActions({ ...base, status: 'done' }, false)).toEqual({ keep: true, goOn: false });
    expect(versionActions({ ...base, status: 'stopped' }, false)).toEqual({ keep: false, goOn: true });
    expect(versionActions({ ...base, status: 'failed' }, false)).toEqual({ keep: false, goOn: true });
    expect(versionActions({ ...base, status: 'done' }, true)).toEqual({ keep: false, goOn: false });
  });
});
