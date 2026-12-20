/**
 * What the user reads about the automated checks that ran after a change. They are described as what they did, never by an internal
 * role name ("reviewer", "test-writer", "critic"): the person did not ask for those and does not know them (QA pass 3 X11).
 */

/** An automated second look at the diff raised a concern. It is a lead, not a test failure. */
export function reviewConcernNote(concern: string): string {
  return `An automated second look at the change raised a concern (not confirmed by a test): ${concern}`;
}

/** Extra checks written for this change did not finish. The project's own tests are a separate result, stated on their own. */
export const EXTRA_CHECKS_UNFINISHED_NOTE =
  "Extra checks written for this change did not finish, so they are not verified. The project's own tests ran separately; their result is above.";

/** Why the automated second look gave no verdict, in plain words. */
export function reviewUnavailableReason(cause: 'no-verdict' | 'failed', detail = ''): string {
  return cause === 'no-verdict' ? 'the automated review recorded no verdict' : `the automated review failed: ${detail}`.slice(0, 200);
}
