/** The local picture runner: started when asked, one process at a time, stopped for real, and stopped after idle minutes. Every process here is a fake. */
import { describe, expect, it } from 'vitest';
import { LocalRunner, type RunnerChild, type RunnerDeps } from '../localRunner';

class FakeChild implements RunnerChild {
  exited = false;
  kills: string[] = [];
  private cbs: Array<(code: number | null) => void> = [];
  constructor(private readonly exitsOnTerm = true) {}
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.kills.push(signal);
    if (signal === 'SIGKILL' || (signal === 'SIGTERM' && this.exitsOnTerm)) this.exit(signal === 'SIGKILL' ? null : 0);
    return true;
  }
  on(_event: 'exit', cb: (code: number | null) => void): void { this.cbs.push(cb); }
  exit(code: number | null): void {
    if (this.exited) return;
    this.exited = true;
    for (const cb of this.cbs) cb(code);
  }
}

function harness(opts: { healthAfter?: number; exitsOnTerm?: boolean } = {}) {
  let clock = 1_000_000;
  const children: FakeChild[] = [];
  const spawned: Array<{ command: string; args: string[] }> = [];
  let healthCalls = 0;
  let tick: (() => void) | null = null;
  const deps: RunnerDeps = {
    python: '/venv/bin/python',
    script: '/app/zimage_runner.py',
    idleMinutes: 10,
    now: () => clock,
    freePort: async () => 5555,
    spawn: (command, args) => {
      spawned.push({ command, args });
      const child = new FakeChild(opts.exitsOnTerm ?? true);
      children.push(child);
      return child;
    },
    health: async () => { healthCalls += 1; return healthCalls > (opts.healthAfter ?? 1); },
    sleep: async () => undefined,
    schedule: (fn) => { tick = fn; return () => { tick = null; }; },
  };
  return {
    runner: new LocalRunner(deps),
    children,
    spawned,
    advance: (ms: number) => { clock += ms; },
    tick: () => tick?.(),
  };
}

describe('the local picture runner', () => {
  it('starts one process on this Mac only, and reuses it', async () => {
    const h = harness();
    const url = await h.runner.ensure();
    expect(url).toBe('http://127.0.0.1:5555');
    await h.runner.ensure();
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]!.args).toEqual(expect.arrayContaining(['--host', '127.0.0.1', '--port', '5555']));
  });

  it('two asks at once start one process, not two', async () => {
    const h = harness();
    const [a, b] = await Promise.all([h.runner.ensure(), h.runner.ensure()]);
    expect(a).toBe(b);
    expect(h.spawned).toHaveLength(1);
  });

  it('kills the process and refuses when it never answers', async () => {
    const h = harness({ healthAfter: 10_000 });
    await expect(h.runner.ensure()).rejects.toThrow('did not start');
    expect(h.children[0]!.kills).toContain('SIGTERM');
    expect(h.children[0]!.exited).toBe(true);
  });

  it('Stop really stops the process, and a later ask starts a new one', async () => {
    const h = harness();
    await h.runner.ensure();
    await h.runner.stop();
    expect(h.children[0]!.exited).toBe(true);
    expect(h.runner.status().state).toBe('stopped');
    await h.runner.ensure();
    expect(h.spawned).toHaveLength(2);
  });

  it('sends SIGKILL when the process ignores SIGTERM', async () => {
    const h = harness({ exitsOnTerm: false });
    await h.runner.ensure();
    await h.runner.stop();
    expect(h.children[0]!.kills).toEqual(['SIGTERM', 'SIGKILL']);
    expect(h.children[0]!.exited).toBe(true);
  });

  it('stops after the idle minutes, and an ask in between keeps it running', async () => {
    const h = harness();
    await h.runner.ensure();
    h.advance(9 * 60_000);
    await h.runner.ensure(); // touches it
    h.advance(9 * 60_000);
    h.tick();
    expect(h.runner.status().state).toBe('running');
    h.advance(2 * 60_000);
    h.tick();
    expect(h.runner.status().state).toBe('stopped');
  });

  it('notices a process that exits by itself, so the next ask starts a new one', async () => {
    const h = harness();
    await h.runner.ensure();
    h.children[0]!.exit(1);
    expect(h.runner.status().state).toBe('stopped');
    await h.runner.ensure();
    expect(h.spawned).toHaveLength(2);
  });
});
