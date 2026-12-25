import type { z } from 'zod';

/** What is wrong with a request, in one line a person can read. A ZodError's own message is a JSON dump of every issue. */
export function requestProblem(error: z.ZodError): string {
  const shown = error.issues.slice(0, 3).map((issue) => (issue.code === 'custom' || !issue.path.length || /[.!?]$/.test(issue.message) ? issue.message : `${issue.path.join('.')}: ${issue.message}`));
  const more = error.issues.length - shown.length;
  return `${shown.join(' ')}${more > 0 ? ` (and ${more} more)` : ''}` || 'The request is not valid.';
}
