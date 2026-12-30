import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { signalTrackedGroups, stopTrackedGroups, trackAs, trackProcessGroup } from '../processGroups';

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
