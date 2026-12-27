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

/** At most three names, then how many more: the report says what failed or was not settled, not every thing tried. */
function named(items: string[]): string {
  const names = items.slice(0, 3).map((item) => item.replace(/[.\s]+$/, ''));
  return `${names.join('; ')}${items.length > names.length ? `; and ${items.length - names.length} more` : ''}`;
}

/** What was checked against the request by calling the code and by using the page, and what was not, so nothing unchecked reads as checked. */
export function triedNote(
  called: { status: string; points: Array<{ id: string; requirement: string }>; held: string[]; open: string[] } | undefined,
  used: { status: string; tried: Array<{ asked: string; verdict: string }>; note?: string } | null,
): string {
  const lines: string[] = [];
  const tried = used?.tried ?? [];
  const broken = tried.filter((item) => item.verdict === 'broken').map((item) => item.asked);
  const missed = tried.filter((item) => item.verdict === 'not_tried').map((item) => item.asked);
  if (tried.length) lines.push(`In a browser, ${tried.length - broken.length - missed.length} of ${tried.length} things asked for work.`);
  if (broken.length) lines.push(`Did not work in the browser: ${named(broken)}.`);
  if (missed.length) lines.push(`Not settled in the browser: ${named(missed)}.`);
  if (used?.status === 'unavailable') lines.push(`It was not tried in a browser: ${used.note?.replace(/[.\s]+$/, '') || 'no reason was given'}.`);
  if (called?.status === 'unavailable' || called?.status === 'no_runner') {
    lines.push(called.points.length
      ? `Checking the code against your request settled ${called.held.length} of ${called.points.length} points; the rest were not checked.`
      : 'The code was not checked against your request: that check could not run here.');
  }
  return lines.join('\n');
}
