/**
 * The `source` property of a node: a file in the repository the diagram came from, with an optional line, written as
 * `path:line` (for example `lib/auth/session.ts:42`). The path is relative to the repository root and uses forward
 * slashes. A value without a line is a file only.
 */

export interface SourceRef {
  path: string;
  line: number | null;
}

/** Splits a `source` value. Only a trailing `:digits` is a line, so a colon earlier in the path is kept. */
export function parseSourceRef(value: string): SourceRef {
  const text = value.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const match = /^(.*):(\d+)$/s.exec(text);
  if (match && match[1]) {
    const line = Number(match[2]);
    if (Number.isSafeInteger(line) && line >= 1) return { path: match[1], line };
  }
  return { path: text, line: null };
}

export function formatSourceRef(ref: SourceRef): string {
  const path = ref.path.replace(/\\/g, '/').replace(/^\.\//, '');
  return ref.line ? `${path}:${ref.line}` : path;
}
