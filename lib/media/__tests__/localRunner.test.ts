/** The local picture runner: started when asked, one process at a time, stopped for real, and stopped after idle minutes. Every process here is a fake. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalRunner, type RunnerChild, type RunnerDeps } from '../localRunner';

class FakeChild implements RunnerChild {
  exited = false;
  kills: string[] = [];
  private cbs: Record<'exit' | 'error', Array<(arg: unknown) => void>> = { exit: [], error: [] };
  constructor(private readonly exitsOnTerm = true, private readonly deaf = false) {}
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.kills.push(signal);
    if (this.deaf) return true;
    if (signal === 'SIGKILL' || (signal === 'SIGTERM' && this.exitsOnTerm)) this.exit(signal === 'SIGKILL' ? null : 0);
    return true;
  }
  on(event: 'exit' | 'error', cb: (arg: never) => void): void { this.cbs[event].push(cb as (arg: unknown) => void); }
  exit(code: number | null): void {
    if (this.exited) return;
    this.exited = true;
    for (const cb of this.cbs.exit) cb(code);
  }
}

function harness(opts: { healthAfter?: number; exitsOnTerm?: boolean; noModel?: boolean; deaf?: boolean } = {}) {
  let clock = 1_000_000;
  const children: FakeChild[] = [];
  const spawned: Array<{ command: string; args: string[]; extra: Record<string, string> }> = [];
  let healthCalls = 0;
  let tick: (() => void) | null = null;
  const deps: RunnerDeps = {
    python: '/venv/bin/python',
    script: '/app/zimage_runner.py',
    idleMinutes: 10,
    now: () => clock,
    freePort: async () => 5555,
    modelPath: () => (opts.noModel ? null : '/models/z-image-q8'),
    newToken: () => `token-${spawned.length + 1}`,
    spawn: (command, args, extra) => {
      spawned.push({ command, args, extra });
      const child = new FakeChild(opts.exitsOnTerm ?? true, opts.deaf ?? false);
      children.push(child);
      return child;
    },
    health: async () => { healthCalls += 1; return healthCalls > (opts.healthAfter ?? 1); },
    sleep: async () => undefined,
    schedule: (fn) => { tick = fn; return () => { tick = null; }; },
  };
  return {
    deps,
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

  it('gives each run its own token and the model folder, through the environment, never in the arguments', async () => {
    const h = harness();
    const lease = await h.runner.acquire();
    expect(lease.token).toBe('token-1');
    const started = h.spawned[0]!;
    expect(started.extra).toEqual({ HF_HUB_OFFLINE: '1', CODOPTIC_RUNNER_TOKEN: 'token-1' });
    expect(started.args).toEqual(expect.arrayContaining(['--model-path', '/models/z-image-q8']));
    expect(started.args.join(' ')).not.toContain('token-1');
    lease.done();
  });

  it('refuses to start before the set up has finished, and starts nothing', async () => {
    const h = harness({ noModel: true });
    await expect(h.runner.ensure()).rejects.toThrow('not set up');
    expect(h.spawned).toHaveLength(0);
  });

  it('does not stop for idleness while a picture is being made, and counts idle from the end of the picture', async () => {
    const h = harness();
    const lease = await h.runner.acquire();
    h.advance(11 * 60_000);
    h.tick();
    expect(h.runner.status().state).toBe('running');
    lease.done();
    h.advance(9 * 60_000);
    h.tick();
    expect(h.runner.status().state).toBe('running');
    h.advance(2 * 60_000);
    h.tick();
    expect(h.runner.status().state).toBe('stopped');
  });

  it('Stop ends even when the process never reports its exit, and says it has stopped', async () => {
    const h = harness({ deaf: true, exitsOnTerm: false });
    await h.runner.ensure();
    await h.runner.stop();
    expect(h.children[0]!.kills).toEqual(['SIGTERM', 'SIGKILL']);
    expect(h.runner.status().state).toBe('stopped');
  });
});

describe('the races between asks, stops and idle checks', () => {
  it('a new ask made while a stop is running waits for the stop, then starts a fresh program', async () => {
    const h = harness();
    const first = await h.runner.acquire();
    first.done();
    const stopping = h.runner.stop();
    const second = h.runner.acquire();
    await stopping;
    const lease = await second;
    expect(h.children[0]!.exited).toBe(true);
    expect(h.spawned).toHaveLength(2);
    expect(lease.token).toBe('token-2');
    lease.done();
  });

  it('an idle check does not stop the program while an ask is waiting for it', async () => {
    const h = harness();
    (await h.runner.acquire()).done();
    h.advance(11 * 60_000);
    const waiting = h.runner.acquire();
    h.tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.children[0]!.exited).toBe(false);
    (await waiting).done();
  });

  it('a stop during the start ends that start, and the next ask starts fresh', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const h = harness();
    const runner = new LocalRunner({ ...(h as unknown as { deps: RunnerDeps }).deps, health: async () => { await gate; return true; } });
    const first = runner.acquire().then(() => 'started', (error: Error) => error.message);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await runner.stop();
    release();
    expect(await first).toContain('stopped while it was starting');
    const lease = await runner.acquire();
    expect(lease.token).toBe('token-2');
    lease.done();
  });

  it('two asks made while the program is starting share that one start, and neither gets an address before it answers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const h = harness();
    const runner = new LocalRunner({ ...h.deps, health: async () => { await gate; return true; } });
    const first = runner.acquire();
    const second = runner.acquire();
    let answered = false;
    void second.then(() => { answered = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answered).toBe(false);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(h.spawned).toHaveLength(1);
    expect(a.token).toBe(b.token);
    a.done();
    b.done();
  });
});
