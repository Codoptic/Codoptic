/**
 * Decides whether a Code run spawns its verification helpers (the test-writer and the clean-context
 * critic) after validation. They cost minutes, so they are skipped when the user asked for no helpers
 * or the change cannot alter behaviour (only comments and blank lines changed). Repository validation
 * still runs either way.
 */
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
  return { run: true };
}

function countLines(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}
