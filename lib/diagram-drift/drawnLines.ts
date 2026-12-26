/**
 * What each source line said when the diagram was drawn, as fingerprints kept with the diagram. The recorded commit cannot say:
 * a repository usually has work that is not committed yet, and every such file then read as moved seconds after the diagram was
 * drawn. A fingerprint, not the text, so no code is stored in the browser.
 */
import { createHash } from 'node:crypto';
import { compile } from '@/lib/dsl/compiler';
import { rewriteDeclProp } from '@/lib/dsl/rewrite';
import { formatSourceRef, parseSourceRef } from '@/lib/dsl/sourceRef';
import { safeReadTextFile } from '@/lib/code-space/runtime/repoMap';

export type DrawnLines = Record<string, string>;

export function lineFingerprint(text: string): string {
  return createHash('sha256').update(text.trim()).digest('hex').slice(0, 16);
}

/** Lines that say nothing about what a box stands for: blank, a comment, an import, a directive, a lone bracket. */
const SAYS_NOTHING = /^(?:$|\/[/*]|\*|#(?!\[)|--|"""|'''|import\b|from\b|export \* from\b|export \{[^}]*\} from\b|package\b|using\b|require\b|['"]use \w+['"]|[)\]}>;,]+$)/;
/** Where a file's main declaration usually starts, across the languages the repository tools read. */
const DECLARES = /^(?:export\b|module\.exports\b|(?:public|private|internal|abstract|final|static|async|pub|open|sealed|data)\s|(?:function|class|def|func|fn|struct|enum|trait|impl|interface|type|object|module|namespace|const|let|var|app|router|server)\b)/;

/** The line a source should point at: the one given, or the first declaration after it when that line says nothing. */
export function declarationLine(lines: string[], wanted: number): number | null {
  const given = lines[wanted - 1]?.trim();
  if (given !== undefined && !SAYS_NOTHING.test(given)) return wanted;
  for (let index = wanted; index < lines.length; index += 1) {
    const text = lines[index]!;
    // Only at the left edge: a declaration inside another one is not what the file is about.
    if (/^\s/.test(text) || SAYS_NOTHING.test(text.trim())) continue;
    if (DECLARES.test(text)) return index + 1;
  }
  return null;
}

/** Points every source at code (an agent often writes line 1, an import) and fingerprints the lines as they are now. */
export async function settleSources(dsl: string, root: string): Promise<{ dsl: string; lines: DrawnLines }> {
  const lines: DrawnLines = {};
  let next = dsl;
  for (const node of compile(dsl).nodes) {
    if (!node.source) continue;
    const ref = parseSourceRef(node.source);
    if (ref.line === null) continue;
    const text = await safeReadTextFile(root, ref.path).catch(() => null);
    if (text === null) continue;
    const all = text.split(/\r?\n/);
    const line = declarationLine(all, ref.line);
    const source = formatSourceRef({ path: ref.path, line });
    if (source !== node.source) next = rewriteDeclProp(next, node.name, 'source', source);
    if (line !== null) lines[source] = lineFingerprint(all[line - 1]!);
  }
  return { dsl: next, lines };
}
