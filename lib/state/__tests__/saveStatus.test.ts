import { describe, expect, it } from 'vitest';
import { getSaveFailures, reportSaveFailed, reportSaveOk, saveFailureMessage } from '../saveStatus';

describe('save status', () => {
  it('lists a failed save until a later save of the same kind works', () => {
    reportSaveFailed('projects');
    reportSaveFailed('projects');
    expect(getSaveFailures()).toEqual(['projects']);
    expect(saveFailureMessage(getSaveFailures())).toMatch(/not saved/);
    reportSaveOk('projects');
    expect(getSaveFailures()).toEqual([]);
    expect(saveFailureMessage(getSaveFailures())).toBeNull();
  });
});
