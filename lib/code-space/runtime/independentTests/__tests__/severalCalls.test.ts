import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { failedInProbe, kindShown } from '../tester';
import { runProbe, withBench, type TestBench } from '../testBench';

const bench: TestBench = { kind: 'node', home: '', folder: '.', extension: '.test.mjs' };
let root = '';
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-calls-'));
  await writeFile(path.join(root, 'half.mjs'), 'export const half = (x) => Math.round(x * 2) / 2;\n');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const probe = (calls: string) => `import { show } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nimport { half } from './half.mjs';\nit('probe', async () => {\n${calls}\n});\n`;
const terminal = { run: async (command: { command: string; args: string[]; cwd?: string }) => {
  const { execFile } = await import('node:child_process');
  return new Promise((resolve) => execFile(command.command, command.args, { cwd: command.cwd ?? root }, (error, out, err) => resolve({ status: error ? 'failed' : 'passed', output: `${out}${err}` })));
} } as never;
const shownBy = (calls: string) => withBench(root, bench, async () => (await runProbe(root, bench, 'P1', probe(calls), undefined, terminal)).shown);

describe('a probe that shows several calls', () => {
  it('keeps each result under its own call, not the last one alone', async () => {
    const shown = await shownBy('await show(() => half(6.74));\nawait show(() => half(6.76));');
    expect(shown).toBe('Call 1: half(6.74)\n6.5\n\nCall 2: half(6.76)\n7');
    expect(kindShown(shown!)).toBeNull();
  }, 20_000);

  it('shows one call as before', async () => {
    expect(await shownBy('await show(() => half(6.74));')).toBe('6.5');
  }, 20_000);

  it('shows an exported function by name, so it is not taken for missing', async () => {
    expect(await shownBy('await show(() => ({ half }));')).toContain('[function half]');
  }, 20_000);

  it('still says when one of the calls failed in the probe itself', async () => {
    const shown = await shownBy('await show(() => half(1));\nawait show(() => nowhere.at.all);');
    expect(failedInProbe(shown!, bench, 'P1')).toBe(true);
  }, 20_000);
});
