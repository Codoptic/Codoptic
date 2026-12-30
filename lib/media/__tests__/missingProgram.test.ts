// @vitest-environment node
/** The picture program's Python is missing or cannot run: the app must say so in plain words, and must not crash or hang. */
import { describe, expect, it } from 'vitest';
import { defaultRunnerDeps, LocalRunner } from '../localRunner';

const SCRIPT = '/nonexistent-codoptic/zimageRunner.py';
const MISSING = 'The picture program is missing. Set it up again in Settings.';

describe('a picture program that cannot be started', () => {
  it('fails the ask at once in plain words, with a real spawn of a Python that is not there', async () => {
    const runner = new LocalRunner(defaultRunnerDeps('/nonexistent-codoptic/venv/bin/python', SCRIPT, () => '/nonexistent-model'));
    await expect(runner.acquire()).rejects.toThrow(MISSING);
    expect(runner.status().state).toBe('stopped');
  });

  it('starts fresh on the next ask, after a program that could not start', async () => {
    let spawns = 0;
    const real = defaultRunnerDeps('/nonexistent-codoptic/venv/bin/python', SCRIPT, () => '/nonexistent-model');
    const runner = new LocalRunner({ ...real, spawn: (c, a, e) => { spawns += 1; return real.spawn(c, a, e); } });
    await expect(runner.acquire()).rejects.toThrow(MISSING);
    await expect(runner.acquire()).rejects.toThrow(MISSING);
    expect(spawns).toBe(2);
  });
});
