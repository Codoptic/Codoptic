import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TerminalRunner } from '../terminalRunner';

let tmpDir: string;
const saved: Record<string, string | undefined> = {};
const names = ['GIT_TERMINAL_PROMPT', 'GIT_EDITOR', 'PAGER', 'GIT_PAGER', 'TERM', 'NO_COLOR'];

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-terminal-noninteractive-'));
  for (const name of names) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
});

afterEach(async () => {
  for (const name of names) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  await rm(tmpDir, { recursive: true, force: true });
});

/** Runs a node one-liner that prints the named variables, so the test sees exactly what the child received. */
async function childEnv(names: string[]): Promise<Record<string, string | null>> {
  const script = `process.stdout.write(JSON.stringify(${JSON.stringify(names)}.map((n) => [n, process.env[n] ?? null])))`;
  const result = await new TerminalRunner().run(
    { kind: 'shell', command: process.execPath, args: ['-e', script], cwd: tmpDir, reason: 'env probe', timeoutMs: 30_000 },
    tmpDir,
  );
  expect(result.status).toBe('passed');
  return Object.fromEntries(JSON.parse(result.output) as [string, string | null][]);
}

describe('non-interactive command defaults', () => {
  it('gives every command a non-prompting git, editor, pager and terminal', async () => {
    const env = await childEnv(['GIT_TERMINAL_PROMPT', 'GIT_EDITOR', 'PAGER', 'GIT_PAGER', 'TERM', 'NO_COLOR']);
    expect(env).toEqual({ GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'false', PAGER: 'cat', GIT_PAGER: 'cat', TERM: 'dumb', NO_COLOR: '1' });
  });

  it('keeps a value the host environment already sets', async () => {
    process.env.PAGER = 'less';
    const env = await childEnv(['PAGER']);
    expect(env.PAGER).toBe('less');
  });
});
