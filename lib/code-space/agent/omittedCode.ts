/**
 * A comment that stands in for code the model left out. The edit deletes the code, the comment takes its place, and the
 * syntax check still passes, so the shape of the change is what is checked: a run of lines is replaced, the new text is
 * far shorter, and it has a comment line that the old text did not have, where those lines were. The words of the comment
 * are not read, so an honest comment with the same shape is refused too, until the same change is sent again.
 */
import { diffLines } from '@/lib/text/diffLines';

/** Comment openers by language. A line that starts with one of them is a comment; in other languages it is code. */
const LINE_COMMENT_BY_EXTENSION: Record<string, string[]> = {
  ts: ['//'], tsx: ['//'], js: ['//'], jsx: ['//'], mjs: ['//'], cjs: ['//'], java: ['//'], kt: ['//'], go: ['//'], rs: ['//'],
  c: ['//'], h: ['//'], cc: ['//'], cpp: ['//'], hpp: ['//'], cs: ['//'], swift: ['//'], php: ['//', '#'],
  py: ['#'], rb: ['#'], sh: ['#'], bash: ['#'], zsh: ['#'], ps1: ['#'], yaml: ['#'], yml: ['#'], toml: ['#'],
  sql: ['--'], lua: ['--'],
  html: ['<!--'], htm: ['<!--'], vue: ['<!--'], svelte: ['<!--'],
};

/** Languages whose block comments open with a slash and star, and whose continuation lines start with a star. */
// CSS is left out: a selector such as `* {` reads like a block-comment line there.
const BLOCK_COMMENT_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'java', 'kt', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'swift', 'php']);

/** A removed run must be at least this long, and this many times the length of what replaces it, to be a stand-in. */
const MIN_LOST_LINES = 5;
const LOST_PER_ADDED_LINE = 3;

export interface StandInEdit {
  /** 1-based line of the comment in the new text. */
  line: number;
  comment: string;
  /** The lines the change removes at that place: what the comment would stand for. */
  lost: string[];
}

function extensionOf(filePath: string): string {
  return filePath.split('.').pop()?.toLowerCase() ?? '';
}

/** Whether one line is a comment in this file's language (by its opener, not by what it says). */
function isCommentLine(line: string, extension: string): boolean {
  const text = line.trim();
  if (!text) return false;
  if ((LINE_COMMENT_BY_EXTENSION[extension] ?? []).some((opener) => text.startsWith(opener))) return true;
  if (!BLOCK_COMMENT_EXTENSIONS.has(extension)) return false;
  // A block comment opens with slash-star; its middle lines start with a star and a space, or are just a star.
  return text.startsWith('/*') || text === '*' || (text.startsWith('* ') && !text.startsWith('*/'));
}

/**
 * The first place where the change replaces a run of lines with a comment line, or undefined. A new file has nothing to lose,
 * and a file in a language with no known comment syntax is not read this way.
 */
export function findStandInEdit(filePath: string, after: string, before?: string): StandInEdit | undefined {
  if (before === undefined) return undefined;
  const extension = extensionOf(filePath);
  if (!LINE_COMMENT_BY_EXTENSION[extension] && !BLOCK_COMMENT_EXTENSIONS.has(extension)) return undefined;
  const oldLines = new Set(before.split('\n'));
  const steps = diffLines(before, after);
  let afterLine = 0;
  for (let at = 0; at < steps.length; ) {
    if (steps[at]!.kind === 'same') {
      afterLine += 1;
      at += 1;
      continue;
    }
    // One place where the text changes: its removed lines and its added lines, in order.
    const lost: string[] = [];
    const added: Array<{ text: string; line: number }> = [];
    while (at < steps.length && steps[at]!.kind !== 'same') {
      const step = steps[at]!;
      if (step.kind === 'removed') lost.push(step.text);
      else {
        afterLine += 1;
        added.push({ text: step.text, line: afterLine });
      }
      at += 1;
    }
    if (lost.length < MIN_LOST_LINES || lost.length < LOST_PER_ADDED_LINE * added.length) continue;
    const comment = added.find((item) => isCommentLine(item.text, extension) && !oldLines.has(item.text));
    if (comment) return { line: comment.line, comment: comment.text.trim(), lost };
  }
  return undefined;
}
