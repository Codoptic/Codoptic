import { describe, expect, it } from 'vitest';
import { ALWAYS_ON_HINT } from '../AlwaysOnSettings';

describe('the Tic always on hint', () => {
  it('says what it does, then what it cannot do', () => {
    expect(ALWAYS_ON_HINT).toMatch(/^Codoptic starts when you log in, and this Mac stays awake while a Tic job runs or is due within 10 minutes\./);
    expect(ALWAYS_ON_HINT.endsWith('It can\u2019t wake a Mac that is already asleep or has its lid closed.')).toBe(true);
  });
});
