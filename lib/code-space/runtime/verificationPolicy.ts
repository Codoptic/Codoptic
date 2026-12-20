/**
 * Decides whether a Code run spawns its verification helpers (the test-writer and the clean-context
 * critic) after validation. Each costs several model turns (minutes on a slow provider), and the agent
 * already ran the project's checks itself, so they run only for large changes or when the user asks for
 * a review. Claude Code, Codex and Cursor do not add a second agent to every small edit either.
 * Repository validation still runs either way.
 */
const ASKED_FOR_REVIEW = /\b(?:review|double[- ]check|second opinion|critique|audit)\b/i;
/** A change touching this many files, or this many changed lines, is large enough to earn a second look. */
export const LARGE_CHANGE_FILES = 4;
export const LARGE_CHANGE_LINES = 150;
const OPT_OUT = /\b(?:do not|don't|dont|no|without)\s+(?:spawn(?:ing)?\s+|use\s+|using\s+|any\s+)*(?:helpers?|sub-?agents?)\b/i;
const COMMENT_LINE = /^\s*(?:$|\/\/|#|\/\*|\*|<!--|--\s|;)/;

export interface ChangedFile {
  beforeContent: string;
  afterContent: string;
  deleted: boolean;
}

export function userOptedOutOfHelpers(prompt: string): boolean {
  return OPT_OUT.test(prompt);
}

/** True when every added or removed line is a comment or blank (multiset line diff). */
export function onlyCommentsChanged(files: ChangedFile[]): boolean {
  if (!files.length) return false;
  for (const file of files) {
    if (file.deleted) return false;
    const before = countLines(file.beforeContent);
    const after = countLines(file.afterContent);
    for (const [line, n] of after) if (n > (before.get(line) ?? 0) && !COMMENT_LINE.test(line)) return false;
    for (const [line, n] of before) if (n > (after.get(line) ?? 0) && !COMMENT_LINE.test(line)) return false;
  }
  return true;
}

export function shouldRunVerificationHelpers(prompt: string, files: ChangedFile[]): { run: boolean; reason?: string } {
  if (userOptedOutOfHelpers(prompt)) return { run: false, reason: 'the request asked for no helpers' };
  if (onlyCommentsChanged(files)) return { run: false, reason: 'only comments or blank lines changed' };
  if (ASKED_FOR_REVIEW.test(prompt)) return { run: true };
  const lines = files.reduce((total, file) => total + changedLineCount(file), 0);
  if (files.length >= LARGE_CHANGE_FILES || lines >= LARGE_CHANGE_LINES) return { run: true };
  return { run: false, reason: `small change (${files.length} file(s), ${lines} changed line(s))` };
}

/** A file name that is a test: test.mjs, a.test.ts, a.spec.js, test_a.py, a_test.go, or anything under test/, tests/ or __tests__/. */
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__)\/|(?:^|\/)(?:tests?|[\w.-]+[._-](?:test|spec)|test[._-][\w.-]+)\.[cm]?[jt]sx?$|(?:^|\/)(?:test_[\w.-]+|[\w.-]+_test)\.(?:py|go|rb|rs)$/i;

/**
 * True when the run itself created a test file (not one of the helper's own under .agent/tests/). The person's
 * request produced tests and the agent ran them, so a second test author adds minutes and little else
 * (live probe P16: 10 minutes after a passing CLI). The clean-context critic still runs.
 */
export function wroteItsOwnTests(entries: Array<{ path: string; existedBefore: boolean; deleted: boolean }>): boolean {
  return entries.some((entry) => !entry.existedBefore && !entry.deleted && !entry.path.startsWith('.agent/tests/') && TEST_PATH.test(entry.path));
}

/**
 * Whether the test-writer helper adds anything once the helpers are on. It does not when the run wrote tests itself,
 * nor for a change that reaches many files in few lines (a rename, an import move) while the project's own tests
 * passed: the existing suite already covers it, and the helper plus the critic took 224 of 380 s on the bench's rename
 * task. A request for a review, or a large change, keeps it.
 */
export function shouldRunTestWriter(prompt: string, files: ChangedFile[], facts: { ownTests: boolean; suiteGreen: boolean }): boolean {
  if (facts.ownTests) return false;
  if (ASKED_FOR_REVIEW.test(prompt)) return true;
  const lines = files.reduce((total, file) => total + changedLineCount(file), 0);
  return !(facts.suiteGreen && lines < LARGE_CHANGE_LINES);
}

function countLines(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

/** Added plus removed lines (multiset line diff). */
export function changedLineCount(file: ChangedFile): number {
  const before = countLines(file.beforeContent);
  const after = countLines(file.deleted ? '' : file.afterContent);
  let changed = 0;
  for (const [line, n] of after) changed += Math.max(0, n - (before.get(line) ?? 0));
  for (const [line, n] of before) changed += Math.max(0, n - (after.get(line) ?? 0));
  return changed;
}
