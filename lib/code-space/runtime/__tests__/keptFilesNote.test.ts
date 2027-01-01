import { describe, expect, it } from 'vitest';
import { keptFilesNote } from '../run/validationPhase';

describe('what the agent is told when it goes on after Keep', () => {
  it('names the files and tests it wrote as its own, and the older ones as older', () => {
    const note = keptFilesNote([
      { path: 'src/rates.js', existedBefore: false },
      { path: 'test/rates.test.js', existedBefore: false },
      { path: 'test/old.test.js', existedBefore: true },
      { path: 'src/gone.js', existedBefore: true, deleted: true },
    ]);
    expect(note).toContain('Files you wrote, which were not there before: src/rates.js, test/rates.test.js');
    expect(note).toContain('Files that were there before and that you changed: test/old.test.js, src/gone.js');
    expect(note).toContain('The tests you wrote (test/rates.test.js) are yours');
  });
  it('says nothing of own tests when there are none', () => {
    expect(keptFilesNote([{ path: 'test/old.test.js', existedBefore: true }])).not.toContain('tests you wrote');
  });
});
