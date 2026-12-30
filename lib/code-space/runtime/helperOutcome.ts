/**
 * The line a helper's result ends with when it worked in its own copy and there was nothing new to put on a branch. Edits that
 * ended up as the files were, such as the same text written again, are said as that. Edits that could not be saved are told elsewhere.
 */
export function isolatedNoBranchNote(editedFiles: readonly string[]): string {
  if (!editedFiles.length) return 'This helper worked in its own copy and made no edits.';
  const names = editedFiles.slice(0, 5).join(', ') + (editedFiles.length > 5 ? ` and ${editedFiles.length - 5} more` : '');
  return `This helper worked in its own copy. After its edits, ${names} ended up exactly as the copy started, so there was nothing new to save on a branch.`;
}
