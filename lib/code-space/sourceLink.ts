/**
 * The address that opens Code Space at a diagram node's source: /code with the project root, the file (relative to
 * that root) and the line. Parsed once, on load, by the workspace.
 */
export interface CodeSpaceSourceTarget {
  root: string;
  /** Empty opens the project without a file. */
  file: string;
  line: number | null;
}

export function codeSpaceSourceHref(target: CodeSpaceSourceTarget): string {
  const params = new URLSearchParams({ root: target.root });
  if (target.file) params.set('file', target.file);
  if (target.line) params.set('line', String(target.line));
  return `/code?${params.toString()}`;
}

export function readCodeSpaceSourceTarget(search: string): CodeSpaceSourceTarget | null {
  const params = new URLSearchParams(search);
  const root = params.get('root')?.trim() ?? '';
  const file = params.get('file')?.trim() ?? '';
  if (!root) return null;
  const line = Number(params.get('line'));
  return { root, file, line: Number.isSafeInteger(line) && line >= 1 ? line : null };
}
