import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { leaderEnded, processStarted, signalTrackedGroups, stopTrackedGroups, trackAs, trackProcessGroup } from '../processGroups';

// Each test starts its own short-lived process in its own group and signals it by that exact pid. Nothing else is touched.
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) child.kill('SIGKILL');
  }
});

function sleeper(script = 'sleep 30'): ChildProcess {
  const child = spawn('sh', ['-c', script], { detached: true, stdio: 'ignore' });
  children.push(child);
  return child;
}

function exitOf(child: ChildProcess): Promise<NodeJS.Signals | null> {
  return new Promise((resolve) => child.once('exit', (_code, signal) => resolve(signal)));
}

const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

describe('shutdown stops the process groups this server started', () => {
  it('signals a tracked group whose pid and start time still match', async () => {
    const child = sleeper();
    const untrack = trackProcessGroup(child.pid!);
    const exit = exitOf(child);
    expect(signalTrackedGroups('SIGTERM')).toBe(1);
    expect(await exit).toBe('SIGTERM');
    untrack();
  });

  it('does not signal a pid whose recorded start time is another process', async () => {
    const child = sleeper();
    const untrack = trackAs(child.pid!, 'Mon Jan  1 00:00:00 2001');
    expect(signalTrackedGroups('SIGTERM')).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(alive(child)).toBe(true);
    untrack();
  });

  it('forgets a group once it is untracked', async () => {
    const child = sleeper();
    const untrack = trackProcessGroup(child.pid!);
    untrack();
    expect(signalTrackedGroups('SIGTERM')).toBe(0);
    expect(alive(child)).toBe(true);
  });

  it('ends a group that ignores SIGTERM with SIGKILL after the grace period', async () => {
    const child = sleeper('trap "" TERM; sleep 30');
    const untrack = trackProcessGroup(child.pid!);
    const exit = exitOf(child);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await stopTrackedGroups(200);
    expect(await exit).toBe('SIGKILL');
    untrack();
  });
});

const groupAlive = (pid: number) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

describe('shutdown also stops what a finished job left running, and an agent shell, but nothing else', () => {
  it('signals the children a finished job left running in its group, and leaves an unrelated process alone', async () => {
    // The job's own shell exits at once; its sleep keeps the group alive after the job is finished.
    const job = sleeper('sleep 30 & exit 0');
    const untrack = trackProcessGroup(job.pid!);
    await exitOf(job);
    leaderEnded(job.pid!);
    const unrelated = sleeper('sleep 30');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(groupAlive(job.pid!)).toBe(true);
    expect(signalTrackedGroups('SIGTERM')).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(groupAlive(job.pid!)).toBe(false);
    expect(alive(unrelated)).toBe(true);
    untrack();
  });

  it('leaves alone a group that took the number later: nobody in it ran when the job ended', async () => {
    // Tracked with its start time already read: a group whose start is not known yet counts as just started, whatever the clock says.
    const later = sleeper('sleep 30 & sleep 1; exit 0');
    const untrack = trackAs(later.pid!, processStarted(later.pid!)!);
    await exitOf(later);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 60_000);
    leaderEnded(later.pid!);
    clock.mockRestore();
    expect(signalTrackedGroups('SIGTERM')).toBe(0);
    expect(groupAlive(later.pid!)).toBe(true);
    process.kill(-later.pid!, 'SIGKILL');
    untrack();
  });

  it('forgets a finished job that left nothing running', async () => {
    const job = sleeper('exit 0');
    trackProcessGroup(job.pid!);
    await exitOf(job);
    leaderEnded(job.pid!);
    expect(signalTrackedGroups('SIGTERM')).toBe(0);
  });

  it('closes an agent-owned shell at shutdown, and leaves a shell the person opened alone', async () => {
    const { createPtySession, getPtySession, disposePtySession } = await import('../ptySessionManager');
    const owned = createPtySession(process.cwd(), 80, 24, 'run-shutdown');
    const user = createPtySession(process.cwd());
    try {
      // The whole of what a shutdown does: bash, the usual shell on Linux, ignores the first signal and ends at the second.
      await stopTrackedGroups(200);
      const deadline = Date.now() + 5_000;
      while (getPtySession(owned.id)?.exitedAt === undefined && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      expect(getPtySession(owned.id)?.exitedAt).toBeDefined();
      expect(getPtySession(user.id)?.exitedAt).toBeUndefined();
    } finally {
      disposePtySession(owned.id);
      disposePtySession(user.id);
    }
  });
});
