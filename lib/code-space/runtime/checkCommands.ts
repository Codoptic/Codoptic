/**
 * Names the runtime uses for the "checks" it reports (audit GM-2). Shared so the validation runner and the
 * supervisor agree on what a placeholder or a syntax-only run is.
 */
/** The sentinel run recorded when no test or build command was detected. It ran nothing. */
export const MANUAL_REVIEW_COMMAND = 'manual review';
/** The fallback run: a syntax check of the changed files. Not a test or a build. */
export const SYNTAX_CHECK_COMMAND = 'syntax check (changed files)';
