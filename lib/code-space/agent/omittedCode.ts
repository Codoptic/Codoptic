/**
 * Placeholder lines a model writes in place of code it did not write out: a comment that is only an ellipsis and a
 * phrase such as "rest of the code unchanged". The file then loses the code the comment stands for, and the syntax check
 * passes it, so the detector looks for the shape instead: a comment-only line whose text is an ellipsis and filler words,
 * that the original file did not have.
 */

/** Code files that have comments of a known shape. Data, prose and config formats are left out. */
const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'java', 'kt', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'swift', 'php',
  'py', 'rb', 'sh', 'bash', 'zsh', 'ps1', 'sql', 'lua', 'html', 'htm', 'css', 'scss', 'vue', 'svelte', 'yaml', 'yml', 'toml',
]);

/** A comment line: its marker, then its text, with a closing marker of a block or HTML comment taken off. */
const COMMENT_LINE = /^\s*(?:\/\/|#|\/\*+|\*(?!\/)|<!--|--)\s?(.*?)\s*(?:\*+\/|-->)?\s*$/;

/** Words that can follow the ellipsis of a placeholder. Any other word means the comment says something real. */
const FILLER = new Set([
  'existing', 'rest', 'remaining', 'unchanged', 'same', 'other', 'others', 'previous', 'omitted', 'more', 'code', 'content',
  'contents', 'implementation', 'logic', 'body', 'as', 'before', 'of', 'the', 'file', 'function', 'functions', 'method',
  'methods', 'lines', 'is', 'here', 'below', 'above', 'continues', 'continue', 'etc', 'and', 'to', 'for', 'in', 'this',
  'that', 'your', 'original', 'prior', 'unmodified', 'no', 'changes', 'change', 'further', 'remains', 'skipped', 'truncated',
  'elided', 'snipped', 'ellipsis',
]);

function isCodePath(filePath: string): boolean {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  return CODE_EXTENSIONS.has(ext);
}

/** Whether one line is a placeholder comment: an ellipsis, then nothing or filler words only. */
export function isPlaceholderLine(line: string): boolean {
  const match = COMMENT_LINE.exec(line);
  if (!match) return false;
  const body = (match[1] ?? '').trim();
  const ellipsis = /^(?:\.{3,}|…)[\s.:!…-]*(.*)$/.exec(body);
  if (!ellipsis) return false;
  const words = (ellipsis[1] ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return words.every((word) => FILLER.has(word));
}

/**
 * The first placeholder line the change introduces, with its 1-based line number, or undefined. A placeholder counts
 * only when the file also lost lines that the new text does not have (the code it stands for): a new file, which has no
 * original, has nothing to lose, so any placeholder in it counts.
 */
export function findOmittedCodeLine(filePath: string, after: string, before?: string): { line: number; text: string } | undefined {
  if (!isCodePath(filePath)) return undefined;
  const afterLines = after.split('\n');
  const original = before === undefined ? undefined : new Set(before.split('\n'));
  if (original) {
    const kept = new Set(afterLines);
    const lost = before!.split('\n').some((line) => line.trim() !== '' && !kept.has(line));
    if (!lost) return undefined;
  }
  for (let index = 0; index < afterLines.length; index += 1) {
    const text = afterLines[index]!;
    if (original?.has(text)) continue;
    if (isPlaceholderLine(text)) return { line: index + 1, text: text.trim() };
  }
  return undefined;
}
