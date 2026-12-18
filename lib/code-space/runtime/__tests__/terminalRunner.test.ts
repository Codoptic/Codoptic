import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TerminalRunner, type TerminalChunk } from '../terminalRunner';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-terminal-runner-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('TerminalRunner', () => {
  it('streams stdout and stderr while preserving the buffered result', async () => {
    const chunks: TerminalChunk[] = [];
    const result = await new TerminalRunner().runStreaming(
      {
        kind: 'test',
        command: process.execPath,
        args: ['-e', 'process.stdout.write("out"); process.stderr.write("err");'],
        cwd: tmpDir,
        reason: 'stream test',
        timeoutMs: 30_000,
      },
      tmpDir,
      (chunk) => {
        chunks.push(chunk);
      },
    );

    expect(result.status).toBe('passed');
    expect(result.output).toContain('out');
    expect(result.output).toContain('err');
    expect(chunks.some((chunk) => chunk.stream === 'stdout' && chunk.chunk.includes('out'))).toBe(true);
    expect(chunks.some((chunk) => chunk.stream === 'stderr' && chunk.chunk.includes('err'))).toBe(true);
  });
});

describe('terminal runner hardening', () => {
  it('clamps timeouts and confines cwd', async () => {
    const { clampCommandTimeout, resolveCommandCwd } = await import('../terminalRunner');
    expect(clampCommandTimeout(undefined)).toBe(120_000);
    expect(clampCommandTimeout(10_000_000)).toBe(600_000);
    expect(clampCommandTimeout(5)).toBe(1_000);
    expect(resolveCommandCwd('/a/b', 'src')).toBe('/a/b/src');
    expect(resolveCommandCwd('/a/b', '../c')).toBeNull();
    expect(resolveCommandCwd('/a/b', '/etc')).toBeNull();
  });

  it('gives commands an empty stdin so a prompt or a read-until-EOF ends immediately (audit T7)', async () => {
    const started = Date.now();
    const result = await new TerminalRunner().runStreaming(
      {
        kind: 'test',
        command: process.execPath,
        args: ['-e', 'let n = 0; process.stdin.on("data", (d) => (n += d.length)); process.stdin.on("end", () => console.log("eof " + n));'],
        cwd: tmpDir,
        reason: 'stdin test',
        timeoutMs: 20_000,
      },
      tmpDir,
      () => {},
    );
    expect(result.status).toBe('passed');
    expect(result.output).toContain('eof 0');
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
