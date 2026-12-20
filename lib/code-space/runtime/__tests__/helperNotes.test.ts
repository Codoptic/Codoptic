import { describe, expect, it } from 'vitest';
import { EXTRA_CHECKS_UNFINISHED_NOTE, reviewConcernNote, reviewUnavailableReason } from '../run/helperNotes';

// QA pass 3 X11: a final summary said the tests passed, then that the "test-writer" had not finished, and named a "reviewer" the user never asked for.
const INTERNAL_ROLES = /\b(reviewer|test-writer|test writer|critic|subagent|helper)\b/i;

describe('notes about the automated checks', () => {
  it('never name an internal role', () => {
    expect(reviewConcernNote('the loop can run forever')).not.toMatch(INTERNAL_ROLES);
    expect(EXTRA_CHECKS_UNFINISHED_NOTE).not.toMatch(INTERNAL_ROLES);
    expect(reviewUnavailableReason('no-verdict')).not.toMatch(INTERNAL_ROLES);
    expect(reviewUnavailableReason('failed', 'timeout')).not.toMatch(INTERNAL_ROLES);
  });
  it('say what the concern is and that a test did not confirm it', () => {
    const note = reviewConcernNote('the loop can run forever');
    expect(note).toContain('the loop can run forever');
    expect(note).toMatch(/not confirmed by a test/);
  });
  it('keep the project test result separate from the unfinished extra checks', () => {
    expect(EXTRA_CHECKS_UNFINISHED_NOTE).toMatch(/project's own tests ran separately/);
    expect(EXTRA_CHECKS_UNFINISHED_NOTE).not.toMatch(/could not be (run|executed)/i);
  });
  it('cut a long failure detail to 200 characters', () => {
    expect(reviewUnavailableReason('failed', 'x'.repeat(500)).length).toBe(200);
  });
});
