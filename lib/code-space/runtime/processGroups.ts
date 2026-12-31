import { execFile, execFileSync } from 'node:child_process';
import { processShared } from '@/lib/processShared';

/**
 * Process groups this server started and must stop when it shuts down. Each is kept with the start time ps reported for its
 * leader, and is signalled only while that pid still has the same start time: a pid alone may since belong to another program.
 */
interface TrackedGroup {
  pid: number;
  /** Unknown for the moment ps takes to answer. */
  started?: string;
  since: number;
  /** When the leader ended with children still running in the group. */
  endedAt?: number;
}

/** A group just started is still ours before ps has answered: a pid is not reused within this time. */
const JUST_STARTED_MS = 5_000;

const tracked = processShared('processGroups.tracked', () => new Set<TrackedGroup>());
const PS_OPTIONS = { env: { ...process.env, LC_ALL: 'C' }, timeout: 2_000 };

/** When a process started, as ps reports it, or null when that cannot be read. */
export function processStarted(pid: number): string | null {
  try {
    return String(execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { ...PS_OPTIONS, stdio: ['ignore', 'pipe', 'ignore'] })).trim() || null;
  } catch {
    return null;
  }
}

/** Keeps a group until the returned function is called. Recorded at once, so a shutdown that comes next still knows it. */
export function trackProcessGroup(pid: number): () => void {
  if (process.platform === 'win32') return () => {};
  const entry: TrackedGroup = { pid, since: Date.now() };
  tracked.add(entry);
  // Asked in the background: every command goes through here, and the server must not wait for ps each time.
  execFile('ps', ['-o', 'lstart=', '-p', String(pid)], PS_OPTIONS, (error, stdout) => {
    if (!error) entry.started = stdout.trim() || undefined;
  });
  return () => {
    tracked.delete(entry);
  };
}

/** Keeps a group under a start time that is already known. */
export function trackAs(pid: number, started: string): () => void {
  const entry: TrackedGroup = { pid, started, since: Date.now() };
  tracked.add(entry);
  return () => {
    tracked.delete(entry);
  };
}

/**
 * Says that a group's leader has ended. A group with nobody left is forgotten; one with children still running is kept, so shutdown
 * stops them.
 */
export function leaderEnded(pid: number): void {
  for (const entry of [...tracked]) {
    if (entry.pid !== pid) continue;
    if (groupAlive(pid)) entry.endedAt = Date.now();
    else tracked.delete(entry);
  }
}

/** True while some process still has this group id. The system does not reuse a pid while it is a live group's id. */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Whether a group whose leader has ended is still ours. Its id is free again once it is empty, so another program may have it since:
 * a group is ours only while a member that already ran when the leader ended is in it.
 */
function leftBehind(entry: TrackedGroup): boolean {
  if (!groupAlive(entry.pid)) return false;
  if (entry.endedAt === undefined) return true;
  const { endedAt } = entry;
  try {
    const rows = String(execFileSync('ps', ['-A', '-o', 'pgid=,lstart='], { ...PS_OPTIONS, stdio: ['ignore', 'pipe', 'ignore'] })).split('\n');
    return rows.some((row) => {
      const [, group, started] = /^\s*(\d+)\s+(.+)$/.exec(row) ?? [];
      return Number(group) === entry.pid && Date.parse(started ?? '') <= endedAt;
    });
  } catch {
    return false;
  }
}

/**
 * Sends the signal to each tracked group that is still ours: its leader has the recorded start time, or the leader has ended and
 * children it started are still running. Returns how many.
 */
export function signalTrackedGroups(signal: NodeJS.Signals): number {
  let signalled = 0;
  for (const entry of [...tracked]) {
    const leader = entry.started ? processStarted(entry.pid) : undefined;
    const ours = entry.started ? leader === entry.started || (leader === null && leftBehind(entry)) : Date.now() - entry.since < JUST_STARTED_MS;
    if (!ours) {
      tracked.delete(entry);
      continue;
    }
    try {
      process.kill(-entry.pid, signal);
      signalled += 1;
    } catch {
      tracked.delete(entry);
    }
  }
  return signalled;
}

/** Asks every tracked group to end, then kills any still running after the grace period. */
export async function stopTrackedGroups(graceMs = 1_000): Promise<void> {
  signalTrackedGroups('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, graceMs));
  signalTrackedGroups('SIGKILL');
}

let installed = false;

/**
 * On SIGTERM or SIGINT, stops the tracked groups, then passes the signal on so the server exits as it did before. Call once at
 * start-up. Windows has no process groups here, so nothing is installed.
 */
export function installShutdownCleanup(): void {
  if (installed || process.platform === 'win32') return;
  installed = true;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      void stopTrackedGroups().finally(() => process.kill(process.pid, signal));
    });
  }
}
