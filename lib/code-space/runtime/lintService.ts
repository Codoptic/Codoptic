import path from 'node:path';

export interface LintDiagnostic {
  file: string;
  line: number;
  col: number;
  severity: 'error' | 'warning';
  message: string;
  rule?: string;
}

const UNIX = /^([^\s:()][^:]*):(\d+):(\d+):\s+(error|warning|err|warn)\s+(.+)$/i;
const TSC = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/i;
const STYLISH_ROW = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}([\w@/.-]+))?\s*$/i;
const STYLISH_FILE = /^(?:[A-Za-z]:)?[\\/]?[^\s:()][^:()]*\.[A-Za-z0-9]+$/;

function severityOf(label: string): 'error' | 'warning' {
  return /warn/i.test(label) ? 'warning' : 'error';
}

/**
 * Reads diagnostics from real tool output: eslint (unix and stylish formats) and tsc. Source code is not lint
 * output, so lines that do not look like a diagnostic are ignored.
 */
export function parseLintOutput(output: string, fallbackPath = 'unknown'): LintDiagnostic[] {
  const diagnostics: LintDiagnostic[] = [];
  let stylishFile: string | null = null;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, '');
    const unix = UNIX.exec(line);
    if (unix) {
      diagnostics.push({ file: unix[1] || fallbackPath, line: Number(unix[2]), col: Number(unix[3]), severity: severityOf(unix[4] ?? ''), message: unix[5]?.trim() || 'lint issue' });
      continue;
    }
    const tsc = TSC.exec(line);
    if (tsc) {
      diagnostics.push({ file: tsc[1] || fallbackPath, line: Number(tsc[2]), col: Number(tsc[3]), severity: severityOf(tsc[4] ?? ''), message: tsc[6]?.trim() || 'type issue', rule: tsc[5] });
      continue;
    }
    const row = STYLISH_ROW.exec(line);
    if (row && stylishFile) {
      diagnostics.push({ file: stylishFile, line: Number(row[1]), col: Number(row[2]), severity: severityOf(row[3] ?? ''), message: row[4]?.trim() || 'lint issue', rule: row[5] });
      continue;
    }
    stylishFile = !line.startsWith(' ') && STYLISH_FILE.test(line.trim()) ? line.trim() : null;
  }
  return diagnostics;
}

/** Keeps diagnostics for the named files. Paths match whether the tool printed them absolute or relative. */
export function filterDiagnosticsToFiles(items: LintDiagnostic[], files: string[], root: string): LintDiagnostic[] {
  if (!files.length) return items;
  const wanted = new Set(files.map((file) => path.resolve(root, file)));
  return items.filter((item) => wanted.has(path.resolve(root, item.file)));
}

export async function readLintsForFiles(files: string[], output?: string, root = process.cwd()): Promise<LintDiagnostic[]> {
  if (!output) return [];
  return filterDiagnosticsToFiles(parseLintOutput(output), files, root);
}
