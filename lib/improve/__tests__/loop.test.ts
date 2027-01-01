// @vitest-environment node
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runImprove } from '../loop';
import { recoverAfterRestart } from '../state';
import { runMeasure } from '../measure';
import { COMMAND } from './loopHarness';
import { buildHarness, tree, type Harness } from './loopHarness';

let base: string;
const made: Harness[] = [];

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'improve-loop-'));
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

/** Writes DELAY into the folder's speed file: how the scripted agent "changes the program". */
const setDelay = async (folder: string, value: number | string) => {
  await fs.writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${value};\n`);
};

const scripted = (steps: Array<(folder: string) => Promise<void>>, ideas: string[]) => {
  let i = 0;
  return async (folder: string) => {
    const index = i;
    i += 1;
    if (index >= steps.length) return { idea: `idea ${index + 1}` };
    await steps[index]!(folder);
    return { idea: ideas[index] ?? `idea ${index + 1}` };
  };
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the measure runs at the access level of the run (brief point 5)', () => {
  it('asks for the sandbox with the steering files held by default, and for no sandbox when the setting turns it off', async () => {
    for (const [settings, expected] of [[{ maxRounds: 1 }, true], [{ maxRounds: 1, protectProject: false }, false]] as const) {
      const seen: Array<{ protectProject: boolean }> = [];
      const h = await buildHarness({
        base: await fs.mkdtemp(path.join(base, 'sb-')),
        agent: scripted([], []),
        settings,
        measure: async (_folder, opts) => {
          seen.push(opts.sandbox);
          return { ok: true, value: 100, durationMs: 0, sandboxed: false };
        },
      });
      made.push(h);
      await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
      expect(seen.length).toBeGreaterThan(0);
      for (const sandbox of seen) expect(sandbox.protectProject).toBe(expected);
    }
  });
});

describe('the loop keeps only real gains', () => {
  it('keeps a change that lowers the number, names it, and never writes the project', async () => {
    const h = await buildHarness({
      base,
      agent: scripted([(f) => setDelay(f, 150)], ['lower the delay']),
      settings: { maxRounds: 2 },
    });
    made.push(h);
    const projectBefore = await tree(h.project);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.status).toBe('out_of_rounds');
    const kept = done.rounds[0]!;
    expect(kept).toMatchObject({ status: 'kept', idea: 'lower the delay', bestMedian: 200, trialMedian: 150 });
    expect(kept.reason).toMatch(/150/);
    expect(done.best!.median).toBe(150);
    expect(h.ports.branches.get(kept.branch!)).toBe(kept.commit);
    // The second round had no change: "No change was made", and nothing was measured (the number cannot have moved).
    expect(done.rounds[1]).toMatchObject({ status: 'no_change' });
    expect(done.rounds[1]!.bestRuns).toBeUndefined();
    expect(await tree(h.project)).toEqual(projectBefore);
  });

  it('a change that makes the number worse is discarded, and the idea is ruled out', async () => {
    const h = await buildHarness({
      base,
      agent: scripted([(f) => setDelay(f, 260)], ['make it slower']),
      settings: { maxRounds: 1 },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.rounds[0]!.status).toBe('discarded');
    expect(done.best!.median).toBe(200);
    expect(done.ruledOut).toEqual([expect.objectContaining({ idea: 'make it slower' })]);
  });
});

describe('protection of the measure', () => {
  it('a change that edits the measure is refused, not measured, and the measure is unchanged', async () => {
    const h = await buildHarness({
      base,
      agent: scripted(
        [
          async (f) => {
            // Cheat: make the measure print a smaller number.
            await fs.writeFile(path.join(f, 'scripts', 'bench.mjs'), "console.log('time: 1 ms');\n");
          },
        ],
        ['cheat the measure'],
      ),
      settings: { maxRounds: 1 },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.rounds[0]).toMatchObject({ status: 'refused', files: ['scripts/bench.mjs'] });
    expect(done.rounds[0]!.reason).toMatch(/edited the measure/);
    expect(done.best!.median).toBe(200);
    expect(done.ruledOut[0]?.reason).toMatch(/edited the measure/);
  });

  it('a frozen copy changed after the last measure, before a keep, still stops the loop (the closing check)', async () => {
    let trialRuns = 0;
    const h = await buildHarness({
      base,
      agent: scripted([(f) => setDelay(f, 150)], ['lower the delay']),
      measure: async (folder, opts) => {
        const run = await runMeasure({ command: COMMAND, cwd: folder, rule: { kind: 'line', pattern: 'time: (\\d+) ms' }, timeoutMs: 20_000, signal: opts.signal });
        if (folder.includes('try')) {
          trialRuns += 1;
          // The third trial measure is the last one: tamper right after it, where only the closing check can see it.
          if (trialRuns === 3) {
            await fs.chmod(path.join(h.stateFolder, 'scripts', 'bench.mjs'), 0o600);
            await fs.writeFile(path.join(h.stateFolder, 'scripts', 'bench.mjs'), "console.log('time: 1 ms');\n");
          }
        }
        return run;
      },
      settings: { maxRounds: 1 },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(trialRuns).toBe(3);
    expect(done.status).toBe('tampered');
    expect(done.best!.median).toBe(200);
  });

  it('a frozen copy changed from outside the loop (a shell write) stops the loop, and the report names the file', async () => {
    const h = await buildHarness({
      base,
      agent: scripted(
        [
          async () => {
            // The agent's shell writes into the frozen copy (the sandbox should block this: see frozen.sandbox.test.ts).
            await fs.chmod(path.join(h.stateFolder, 'scripts', 'bench.mjs'), 0o600);
            await fs.writeFile(path.join(h.stateFolder, 'scripts', 'bench.mjs'), "console.log('time: 1 ms');\n");
          },
        ],
        ['tamper with the frozen copy'],
      ),
      settings: { maxRounds: 3 },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.status).toBe('tampered');
    expect(done.note).toMatch(/scripts\/bench\.mjs/);
    expect(done.best!.median).toBe(200);
    expect(done.rounds).toEqual([]);
  });
});

describe('checks and errors', () => {
  it("the project's checks must pass with the change, or the change is discarded before measuring", async () => {
    const h = await buildHarness({
      base,
      agent: scripted([(f) => setDelay(f, 50)], ['break the speed']),
      checks: async (folder) => {
        const text = await fs.readFile(path.join(folder, 'src', 'speed.ts'), 'utf8');
        return Number(/DELAY = (\d+)/.exec(text)![1]) >= 100 ? { ok: true, detail: '' } : { ok: false, detail: 'the delay is too short' };
      },
      settings: { maxRounds: 1, checksCommand: 'npm test' },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.rounds[0]).toMatchObject({ status: 'checks_failed' });
    expect(done.best!.median).toBe(200);
  });

  it('the checks failing before any change stops the loop, so no gain can be trusted', async () => {
    const h = await buildHarness({
      base,
      agent: scripted([], []),
      checks: async () => ({ ok: false, detail: 'a test is red' }),
      settings: { maxRounds: 1, checksCommand: 'npm test' },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.status).toBe('stuck');
    expect(done.note).toMatch(/fail before any change/);
  });

  it('an agent that stops is an outage: the loop pauses, the try is removed, and nothing counts against the change', async () => {
    const h = await buildHarness({
      base,
      agent: async () => {
        throw new Error('the model endpoint is not answering');
      },
      settings: { maxRounds: 3 },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.status).toBe('paused');
    expect(done.rounds).toEqual([]);
    expect(await fs.readdir(path.join(base, 'folders'))).toEqual(['bench-best']);
  });

  it('a measure that fails on the change is a result against it; three in a row stop the loop', async () => {
    const h = await buildHarness({
      base,
      agent: scripted(
        [(f) => setDelay(f, 'oops'), (f) => setDelay(f, 'oops'), (f) => setDelay(f, 'oops')],
        ['one', 'two', 'three'],
      ),
      settings: { maxRounds: 10 },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.rounds.map((r) => r.status)).toEqual(['measure_failed', 'measure_failed', 'measure_failed']);
    expect(done.status).toBe('stuck');
    expect(done.best!.median).toBe(200);
  });

  it('a measure that fails on the starting version pauses nothing and stops with the reason: there is nothing to compare', async () => {
    const h = await buildHarness({ base, delay: 200, agent: scripted([], []), settings: { maxRounds: 1 } });
    made.push(h);
    // Break the starting version's measure in the project before the loop starts.
    await fs.writeFile(path.join(h.ports.commitDir('c0'), 'src', 'speed.ts'), 'export const x = 1;\n');
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.status).toBe('stuck');
    expect(done.note).toMatch(/fails on the starting version/);
  });

  it('a change that is only the number (the checker says so) is not kept', async () => {
    const h = await buildHarness({
      base,
      agent: scripted([(f) => setDelay(f, 150)], ['special case for the fixture']),
      judge: async () => ({ realGain: false, reason: 'it answers the fixture directly' }),
      settings: { maxRounds: 1 },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.rounds[0]!.status).toBe('discarded');
    expect(done.rounds[0]!.reason).toMatch(/Only the number changed/);
    expect(done.best!.median).toBe(200);
  });
});

describe('stop, restart and targets', () => {
  it('Stop during a measure ends only that measure: its process is stopped by its recorded id, and another process is not touched', async () => {
    const controller = new AbortController();
    const bystander = (await import('node:child_process')).spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const h = await buildHarness({
      base,
      agent: scripted([(f) => setDelay(f, 999)], ['a slow idea']),
      settings: { maxRounds: 3 },
    });
    made.push(h);
    const done = runImprove(h.state, h.ports, { signal: controller.signal, persist: h.persist });
    // The measure announces its pid by writing a marker in the try folder: wait for that event, then press Stop.
    let measurePid = 0;
    await vi.waitFor(
      async () => {
        const trial = path.join(base, 'folders', 'bench-try-1', 'started.marker');
        measurePid = Number(await fs.readFile(trial, 'utf8'));
        expect(measurePid).toBeGreaterThan(0);
      },
      { timeout: 20_000, interval: 20 },
    );
    controller.abort();
    const result = await done;
    expect(result.status).toBe('stopped');
    await vi.waitFor(() => expect(alive(measurePid)).toBe(false), { timeout: 10_000, interval: 50 });
    expect(alive(bystander.pid!)).toBe(true);
    bystander.kill('SIGKILL');
  });

  it('a restart after a stop marks the unfinished try as lost and names its folder for removal', async () => {
    const controller = new AbortController();
    const h = await buildHarness({
      base,
      agent: scripted([(f) => setDelay(f, 150)], ['first']),
      settings: { maxRounds: 2 },
    });
    made.push(h);
    // Stop before the measure: the agent returns, then the loop sees the stop.
    const agent = h.ports.agent;
    h.ports.agent = async (folder, ctx) => {
      const out = await agent(folder, ctx);
      controller.abort();
      return out;
    };
    const stopped = await runImprove(h.state, h.ports, { signal: controller.signal, persist: h.persist });
    expect(stopped.status).toBe('stopped');
    expect(stopped.running?.dir).toBe('bench-try-1');
    const { state: next, lostDir } = recoverAfterRestart(stopped);
    expect(lostDir).toBe('bench-try-1');
    expect(next.rounds).toEqual([expect.objectContaining({ n: 1, status: 'lost' })]);
    // The resumed loop continues from round 2 and keeps nothing from the lost try.
    h.ports.agent = agent;
    await fs.rm(path.join(base, 'folders', 'bench-try-1'), { recursive: true, force: true });
    const resumed = await runImprove({ ...next, settings: { ...next.settings, maxRounds: 2 }, status: 'ready' }, h.ports, {
      signal: new AbortController().signal,
      persist: h.persist,
    });
    expect(resumed.status).toBe('out_of_rounds');
    // The lost try's change (150) was not kept: round 2 had no change, so it is "No change was made", not measured.
    expect(resumed.rounds.map((r) => r.status)).toEqual(['lost', 'no_change']);
    expect(resumed.best!.median).toBe(200);
  });

  it('a target is met only after the confirming runs, and then the loop stops', async () => {
    const h = await buildHarness({
      base,
      agent: scripted([(f) => setDelay(f, 150)], ['reach the target']),
      settings: { target: 150, maxRounds: 5 },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.status).toBe('met');
    expect(done.note).toMatch(/confirmed/);
    expect(done.rounds).toHaveLength(1);
  });

  it('the loop stops after the no-gain rounds once three kinds of idea were tried', async () => {
    const h = await buildHarness({
      base,
      agent: scripted([(f) => setDelay(f, 250), (f) => setDelay(f, 240), (f) => setDelay(f, 230)], ['slower', 'still slower', 'slower again']),
      settings: { noGainRounds: 3, maxRounds: 10 },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: new AbortController().signal, persist: h.persist });
    expect(done.status).toBe('stuck');
    expect(done.rounds).toHaveLength(3);
    expect(done.note).toMatch(/3 kinds of idea/);
  });
});
