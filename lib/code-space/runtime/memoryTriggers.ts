/**
 * When the run's work has moved on enough to look its memory up again: the same error coming back a second time, or the files moving
 * to a top folder it has not worked in before. Each error text and each folder asks once, so a long run asks a handful of times at most.
 */
export class RecallTriggers {
  private readonly asked = new Set<string>();
  private readonly errorCounts = new Map<string, number>();
  private lastFolder: string | undefined;

  /** The text to look memory up for, or null. Never throws and never blocks: the caller runs the lookup in the background. */
  observe(call: { name: string; input?: unknown }, content: string, isError: boolean): string | null {
    if (isError) {
      const key = `error:${content.toLowerCase().replace(/\d+/g, '#').slice(0, 160)}`;
      const count = (this.errorCounts.get(key) ?? 0) + 1;
      this.errorCounts.set(key, count);
      if (count === 2 && !this.asked.has(key)) {
        this.asked.add(key);
        return content.slice(0, 600);
      }
    }
    const paths = pathsOf(call.input);
    const folders = [...new Set(paths.map(topFolder))];
    for (const folder of folders) {
      if (this.lastFolder === undefined) {
        this.lastFolder = folder;
        continue;
      }
      if (folder === this.lastFolder) continue;
      this.lastFolder = folder;
      const key = `folder:${folder}`;
      if (this.asked.has(key)) continue;
      this.asked.add(key);
      return paths.filter((path) => topFolder(path) === folder).join('\n');
    }
    return null;
  }
}

function topFolder(path: string): string {
  const clean = path.replace(/^\.\//, '');
  return clean.includes('/') ? clean.split('/')[0]! : '.';
}

/** The file paths a call names: its path, its paths, and the paths of each edit or file. */
function pathsOf(input: unknown): string[] {
  if (!input || typeof input !== 'object') return [];
  const record = input as Record<string, unknown>;
  const out: string[] = [];
  if (typeof record.path === 'string') out.push(record.path);
  if (Array.isArray(record.paths)) out.push(...record.paths.filter((path): path is string => typeof path === 'string'));
  for (const list of [record.edits, record.files]) {
    if (Array.isArray(list)) for (const item of list) if (item && typeof item === 'object' && typeof (item as { path?: unknown }).path === 'string') out.push((item as { path: string }).path);
  }
  return out.filter((path) => path.length > 0);
}
