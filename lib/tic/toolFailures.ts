/**
 * Tools that did not work, by the kind of slip they were. When the same kind of failure comes three times in a row, the model is
 * told the cause and what to do instead, in plain words, with its next result. A success starts the count again.
 */

const TIMES = 3;

/** The kind of a tool's failure: the tool name and the slip, from its message. The same slip gives the same kind. */
export function failureKind(tool: string, message: string): string {
  let slip = 'other';
  if (/Give the file name|Give a file name inside/u.test(message)) slip = 'no-name';
  else if (/full path|leading slash|inside your Tic folder|cannot use "\.\."|do not use "\.\."/u.test(message)) slip = 'path';
  else if (/whole text|text of at most|Content must be/u.test(message)) slip = 'text';
  else if (/is a folder|that name is a folder|names a folder/iu.test(message)) slip = 'folder';
  return `${tool}:${slip}`;
}

/** The cause and the fix for a kind of failure, in plain words. */
export function failureHint(kind: string, message: string): string {
  const slip = kind.split(':')[1];
  if (slip === 'path') return 'Three writes in a row failed because the path was not a name inside your Tic folder. Write it as a relative path with no leading slash, no ~ and no .., such as trial/ledgers/ledger-01.txt.';
  if (slip === 'no-name') return 'Three writes in a row had no file name. Put the file name in path, such as trial/ledgers/ledger-01.txt, and the whole text in content.';
  if (slip === 'text') return 'Three writes in a row had no usable text. Put the whole text of the file in content as one string, and keep it under the size limit.';
  if (slip === 'folder') return 'Three writes in a row named a folder. Add a file name to the end of the path, such as trial/report.md.';
  return `Three times in a row the same thing failed: ${message.slice(0, 160)} Change what you try before writing again.`;
}

/** Counts the failures of one kind in a row for one turn. */
export class FailureStreak {
  private last: string | undefined;
  private count = 0;

  /** Notes a failure. Returns the cause and the fix once the same kind has come [TIMES] times in a row. */
  note(tool: string, message: string): string | undefined {
    const kind = failureKind(tool, message);
    this.count = kind === this.last ? this.count + 1 : 1;
    this.last = kind;
    return this.count >= TIMES ? failureHint(kind, message) : undefined;
  }

  /** A tool worked: the count starts again. */
  success(tool: string): void {
    this.last = undefined;
    this.count = 0;
    void tool;
  }
}
