/**
 * The line a helper's result ends with when it worked in its own copy and there was nothing new to put on a branch. Edits that
 * ended up as the files were, such as the same text written again, are said as that. Edits that could not be saved are told elsewhere.
 */
export function isolatedNoBranchNote(editedFiles: readonly string[]): string {
  if (!editedFiles.length) return 'This helper worked in its own copy and made no edits.';
  const names = editedFiles.slice(0, 5).join(', ') + (editedFiles.length > 5 ? ` and ${editedFiles.length - 5} more` : '');
  return `This helper worked in its own copy. After its edits, ${names} ended up exactly as the copy started, so there was nothing new to save on a branch.`;
}

/**
 * A resumed step's try that changed nothing new keeps the files of its earlier try, on the branch they were saved to. The note
 * the helper ends with says it made no edits, which is wrong for that step, so the note is replaced by one that names the branch.
 */
export function withKeptWork(summary: string, branch: string, files: readonly string[]): string {
  const names = files.slice(0, 5).join(', ') + (files.length > 5 ? ` and ${files.length - 5} more` : '');
  const kept = `This try changed nothing new. The step's files from its earlier try are kept on branch ${branch} (${names}).`;
  const note = /This helper worked in its own copy(?: and made no edits\.|\. After its edits, [^\n]*? so there was nothing new to save on a branch\.)/;
  return note.test(summary) ? summary.replace(note, kept) : summary;
}
