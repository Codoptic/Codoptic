/** Writers one run may have working at once. CODE_SPACE_MAX_WRITERS lowers it, for a provider with a small quota. */
export const MAX_WRITERS_AT_ONCE = 20;

export function writersAtOnce(): number {
  const set = Number(process.env.CODE_SPACE_MAX_WRITERS);
  return Number.isInteger(set) && set >= 1 ? Math.min(set, MAX_WRITERS_AT_ONCE) : MAX_WRITERS_AT_ONCE;
}

/**
 * Which files each file waits for: those in the same list that it says it calls into. A wait that would close a circle is
 * left out, taken in the order listed, so two files that call each other are still both written.
 */
export function waitsFor(files: ReadonlyArray<{ path: string; uses?: readonly string[] }>): Map<string, Set<string>> {
  // Models write the same path with and without a leading "./".
  const plain = (value: string) => value.replace(/^(?:\.\/)+/, '');
  const listed = new Map(files.map((file) => [plain(file.path), file.path]));
  const waits = new Map(files.map((file) => [file.path, new Set<string>()]));
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return [...(waits.get(from) ?? [])].some((next) => reaches(next, to, seen));
  };
  for (const file of files) {
    for (const named of file.uses ?? []) {
      const used = listed.get(plain(named));
      if (used !== undefined && !reaches(used, file.path)) waits.get(file.path)!.add(used);
    }
  }
  return waits;
}

/** Runs `start` for each file as soon as the files it waits for have ended, whether or not they were written. */
export async function runInDependencyOrder<F extends { path: string; uses?: readonly string[] }>(files: readonly F[], start: (file: F) => Promise<void>): Promise<void> {
  const waits = waitsFor(files);
  const done = new Map<string, Promise<void>>();
  const release = new Map<string, () => void>();
  for (const file of files) done.set(file.path, new Promise<void>((resolve) => release.set(file.path, resolve)));
  await Promise.all(
    files.map(async (file) => {
      await Promise.all([...waits.get(file.path)!].map((used) => done.get(used)));
      try {
        await start(file);
      } finally {
        release.get(file.path)!();
      }
    }),
  );
}

/** Lets up to `limit` writers work at once. Two that own the same file never overlap; the later one waits. */
export class WriterSlots {
  private readonly working = new Set<readonly string[]>();
  private waiting: Array<() => void> = [];

  constructor(private readonly limit: () => number = writersAtOnce) {}

  async run<T>(files: readonly string[], work: () => Promise<T>): Promise<T> {
    while (this.working.size >= this.limit() || [...this.working].some((owned) => owned.some((file) => files.includes(file)))) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.working.add(files);
    try {
      return await work();
    } finally {
      this.working.delete(files);
      const woken = this.waiting;
      this.waiting = [];
      for (const wake of woken) wake();
    }
  }
}
