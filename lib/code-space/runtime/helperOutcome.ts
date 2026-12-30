/**
 * The line a helper's result ends with when it worked in its own copy and its edits did not reach a branch. It says what
 * was in the copy, so a person is not told "changed no files" about a copy that had edits.
 */
export function isolatedNoBranchNote(editedFiles: readonly string[]): string {
  if (!editedFiles.length) return 'This helper worked in its own copy and made no edits.';
  const names = editedFiles.slice(0, 5).join(', ') + (editedFiles.length > 5 ? ` and ${editedFiles.length - 5} more` : '');
  return `This helper worked in its own copy. Its edits to ${names} were not saved on a branch, so they are not in your working tree.`;
}
