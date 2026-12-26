/**
 * A mechanical check of a finished research report: no model call. It lists citation markers with no matching source,
 * and sources that failed to load, so the reader sees the gaps rather than a clean-looking report.
 */

export interface CheckableSource {
  id: number;
  url: string;
  status?: string;
  read_error?: string | null;
}

const MARKER = /\[(\d{1,3})\]/g;
const FAILED_STATUS = /fail|error|block|timeout|not[ _-]?read/i;

export function checkCitations(report: string, sources: CheckableSource[]): string[] {
  const known = new Set(sources.map((s) => s.id));
  const unknown = new Set<number>();
  for (const match of report.matchAll(MARKER)) {
    const id = Number(match[1]);
    if (!known.has(id)) unknown.add(id);
  }
  const lines: string[] = [];
  if (unknown.size) lines.push(`Citations with no matching source: ${[...unknown].map((id) => `[${id}]`).join(', ')}`);
  for (const source of sources) {
    const failed = Boolean(source.read_error) || (source.status !== undefined && FAILED_STATUS.test(source.status));
    if (failed) {
      const reason = source.read_error ? `: ${source.read_error}` : source.status ? ` (${source.status})` : '';
      lines.push(`Source failed to load: [${source.id}] ${source.url}${reason}`);
    }
  }
  return lines;
}
