import { safeReadTextFile } from '@/lib/code-space/runtime/repoMap';
import { parseSourceRef } from '@/lib/dsl/sourceRef';
import { redactSecretText } from '@/lib/security/secrets';

export interface SnippetLine {
  number: number;
  text: string;
  /** True for the line the node names. */
  current: boolean;
}

const MAX_LINE_CHARS = 200;

/**
 * The lines around a node's declaration, read now and never stored. Secret files are refused by the same reader every
 * context path uses; the text is redacted before it leaves the server. Null when the file or line cannot be read.
 */
export async function readSnippet(root: string, source: string, radius = 1): Promise<{ path: string; lines: SnippetLine[] } | null> {
  const ref = parseSourceRef(source);
  if (!ref.line || ref.line < 1) return null;
  const content = await safeReadTextFile(root, ref.path);
  if (content === null) return null;
  const all = content.split(/\r?\n/);
  if (ref.line > all.length) return null;
  const from = Math.max(1, ref.line - radius);
  const to = Math.min(all.length, ref.line + radius);
  const window = all.slice(from - 1, to).map((text) => redactSecretText(text).slice(0, MAX_LINE_CHARS));
  return {
    path: ref.path,
    lines: window.map((text, index) => ({ number: from + index, text, current: from + index === ref.line })),
  };
}
