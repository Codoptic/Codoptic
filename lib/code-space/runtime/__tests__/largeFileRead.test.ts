import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-large-read-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function ctx(): CodeAgentContext {
  return {
    root,
    runId: 'run-large',
    projectId: 'p',
    sessionId: 's',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

const read = (input: Record<string, unknown>) =>
  new ToolExecutor().execute({ id: 'r', name: 'read_file', input } as ToolCall, ctx());

/** ~5 MiB of numbered lines, above the 4 MiB whole-file limit. */
async function writeBigLog(name = 'big.log'): Promise<void> {
  const line = (n: number) => `line ${n} ${'x'.repeat(40)}`;
  const lines: string[] = [];
  for (let n = 1; n <= 90_000; n += 1) lines.push(line(n));
  await writeFile(path.join(root, name), lines.join('\n'), 'utf8');
}

describe('read_file on a file above the whole-file limit (audit T10)', () => {
  it('streams the requested line range instead of refusing', async () => {
    await writeBigLog();
    const result = await read({ path: 'big.log', startLine: 70_000, endLine: 70_002 });
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('only lines 70000-70002 are shown');
    expect(result.content).toContain('70000: line 70000 ');
    expect(result.content).toContain('70002: line 70002 ');
    expect(result.content).not.toContain('line 70003 ');
    expect(result.content).toMatch(/startLine 70003/);
  });

  it('defaults to the first lines and says so', async () => {
    await writeBigLog();
    const result = await read({ path: 'big.log' });
    expect(result.content).toContain('1: line 1 ');
    expect(result.content).toMatch(/only lines 1-400 are shown/);
  });

  it('still refuses a range past the end, a binary file, and a secret file', async () => {
    await writeBigLog();
    expect((await read({ path: 'big.log', startLine: 5_000_000 })).isError).toBe(true);
    await writeFile(path.join(root, 'blob.dat'), Buffer.concat([Buffer.from([0, 1, 2, 3]), Buffer.alloc(5 * 1024 * 1024, 65)]));
    expect((await read({ path: 'blob.dat' })).isError).toBe(true);
    await writeFile(path.join(root, '.env'), 'KEY=1\n'.repeat(900_000), 'utf8');
    const secret = await read({ path: '.env', startLine: 1 });
    expect(secret.isError).toBe(true);
    expect(secret.content).toMatch(/holds secrets/);
  });

  it('redacts a key that appears in the streamed lines', async () => {
    await writeBigLog();
    const fake = 'sk-fr-' + 'a1b2c3d4e5f6a7b8c9d0e1f2';
    const big = Array.from({ length: 90_000 }, (_, i) => (i === 4 ? `token ${fake}` : `line ${i + 1} ${'x'.repeat(40)}`)).join('\n');
    await writeFile(path.join(root, 'big.log'), big, 'utf8');
    const result = await read({ path: 'big.log', startLine: 1, endLine: 10 });
    expect(result.content).not.toContain(fake);
    expect(result.content).toContain('[REDACTED]');
  });
});
