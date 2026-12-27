import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { redactSecretText } from '@/lib/security/secrets';
import { reverseDir } from './limits';

/** Bump when the formatting changes, so formatted copies made by older code are not reused. */
export const FORMAT_VERSION = '1';

/**
 * One statement per line, blocks indented. The TypeScript parser (a runtime dependency) reads the script; strings,
 * template literals, regular expressions and comments are kept as written. A script it cannot print is returned as it is.
 */
export function formatJs(text: string): string {
  try {
    const file = ts.createSourceFile('bundle.js', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    return ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: false }).printFile(file);
  } catch {
    return text;
  }
}

/**
 * The formatted, redacted text of one script, made once and kept by the hash of its bytes. Redaction covers the whole
 * text before anything is cut or stored, so a credential is never kept or shown.
 */
export function formattedJs(text: string): string {
  const key = createHash('sha256').update(`${FORMAT_VERSION}\n${text}`).digest('hex');
  const dir = path.join(reverseDir(), 'formatted');
  const file = path.join(dir, `${key}.js`);
  if (existsSync(file)) return readFileSync(file, 'utf8');
  const out = redactSecretText(formatJs(text));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, out, { mode: 0o600 });
  renameSync(tmp, file);
  return out;
}
