import { execFile } from 'node:child_process';
import { groupCpuSeconds, WORKING_CPU_SHARE } from './terminalRunner';

/** The test files named in the commands of a process group: node --test and others start one process for each file. */
export function testFilesIn(commands: string[], root: string): string[] {
  const files = new Set<string>();
  for (const command of commands) {
    const named = command.split(/\s+/).filter((word) => /(?:^|[/._-])(?:tests?|specs?|__tests__)(?:[/._-]|$)/i.test(word) && /\.(?:[cm]?[jt]sx?|py|rb)$/.test(word));
    // A command with many files is the runner itself: it does not say which one is still going.
    if (named.length === 1) files.add(named[0]!.startsWith(`${root}/`) ? named[0]!.slice(root.length + 1) : named[0]!);
  }
  return [...files].slice(0, 5);
}

function groupCommands(pid: number): Promise<string[]> {
  if (process.platform === 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('ps', ['-axww', '-o', 'pgid=,command='], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) return resolve([]);
      resolve(stdout.split('\n').flatMap((line) => {
        const match = /^\s*(\d+)\s+(.+)$/.exec(line);
        return match && Number(match[1]) === pid ? [match[2]!] : [];
      }));
    });
  });
}

/**
 * Watches a suite for a hang: nothing printed, and no processor time used, for `idleMs`. It counts from the start. The older rule,
 * silence after the command's own time limit, let each check of a long goal wait 10 minutes for one test file that never exited, five
 * times in a row (2 January 2027). A silent suite that is working is left to that older rule.
 */
export class SuiteWatch {
  private pid: number | undefined;
  private cpu: number | undefined;
  private activeAt = Date.now();
  private sampledAt = Date.now();
  private sampling = false;
  private readonly timer: NodeJS.Timeout;
  /** The test files still running when it was stopped. */
  stillRunning: string[] = [];

  constructor(private readonly idleMs: number, private readonly root: string, private readonly onHang: () => void) {
    this.timer = setInterval(() => void this.sample(), Math.max(50, Math.floor(idleMs / 6)));
    this.timer.unref?.();
  }

  started(pid: number): void {
    this.pid = pid;
  }

  printed(): void {
    this.activeAt = Date.now();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async nameRunning(): Promise<void> {
    if (this.pid !== undefined) this.stillRunning = testFilesIn(await groupCommands(this.pid), this.root);
  }

  private async sample(): Promise<void> {
    if (this.sampling || this.pid === undefined) return;
    this.sampling = true;
    try {
      const cpu = await groupCpuSeconds(this.pid);
      const now = Date.now();
      // Unreadable, or the first reading: nothing is known, so it counts as working.
      if (cpu === undefined || this.cpu === undefined || Math.abs(cpu - this.cpu) >= ((now - this.sampledAt) / 1000) * WORKING_CPU_SHARE) this.activeAt = now;
      this.cpu = cpu;
      this.sampledAt = now;
      if (now - this.activeAt < this.idleMs) return;
      this.stop();
      await this.nameRunning();
      this.onHang();
    } finally {
      this.sampling = false;
    }
  }
}
