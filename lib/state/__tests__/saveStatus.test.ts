import { describe, expect, it } from 'vitest';
import { getSaveFailures, reportSaveFailed, reportSaveOk, saveFailureMessage } from '../saveStatus';

describe('save status', () => {
  it('lists a failed save until a later save of the same kind works', () => {
    reportSaveFailed('projects');
    reportSaveFailed('projects');
    expect(getSaveFailures()).toEqual(['projects']);
    // The database copy still saved, so nothing is lost and nothing is said.
    expect(saveFailureMessage(getSaveFailures())).toBeNull();
    reportSaveFailed('catalog');
    expect(saveFailureMessage(getSaveFailures())).toMatch(/not saved/);
    reportSaveOk('catalog');
    reportSaveOk('projects');
    expect(getSaveFailures()).toEqual([]);
    expect(saveFailureMessage(getSaveFailures())).toBeNull();
  });
});
