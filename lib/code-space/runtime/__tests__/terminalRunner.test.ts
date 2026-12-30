import { execFileSync } from 'node:child_process';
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

describe('TerminalRunner from the terminal audit', () => {
  const sh = (script: string, timeoutMs = 10_000) => ({ kind: 'test' as const, command: '/bin/sh', args: ['-c', script], cwd: tmpDir, reason: 'audit', timeoutMs });

  it('returns when the shell exits even if a background process keeps the output open', async () => {
    const started = Date.now();
    const result = await new TerminalRunner().run(sh('sleep 30 & echo started'), tmpDir, undefined, { allowRisky: true });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.status).toBe('passed');
    expect(result.timedOut).toBe(false);
    expect(result.output).toContain('started');
    expect(result.output).toContain('background process');
  });

  it('strips colour codes from the output the model sees', async () => {
    const result = await new TerminalRunner().run(sh("printf '\\033[31mred\\033[0m plain'"), tmpDir, undefined, { allowRisky: true });
    expect(result.output).toBe('red plain');
  });

  it('says a stopped command was cancelled', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    const result = await new TerminalRunner().run(sh('sleep 30'), tmpDir, controller.signal, { allowRisky: true });
    expect(result.status).toBe('skipped');
    expect(result.output).toMatch(/cancelled/);
  });

  it('does not wait on an editor that cannot open: a commit without a message ends at once', async () => {
    const saved = { EDITOR: process.env.EDITOR, VISUAL: process.env.VISUAL, GIT_EDITOR: process.env.GIT_EDITOR };
    const identity = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' };
    Object.assign(process.env, identity, { EDITOR: 'vi', VISUAL: 'vi' });
    delete process.env.GIT_EDITOR;
    try {
      execFileSync('git', ['init', '-q', tmpDir]);
      const startedAt = Date.now();
      const result = await new TerminalRunner().run(
        { kind: 'shell', command: 'git', args: ['-C', tmpDir, 'commit', '--allow-empty'], cwd: tmpDir, reason: 'editor test', timeoutMs: 4_000 },
        tmpDir,
      );
      expect(result.timedOut).toBeFalsy();
      expect(Date.now() - startedAt).toBeLessThan(3_500);
      expect(result.exitCode).not.toBe(0);
    } finally {
      for (const name of Object.keys(identity)) delete process.env[name];
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe('a secret split across output writes', () => {
  // The fake token is 36 characters after ghp_, written in two pieces with a pause between them.
  it('does not reach the live stream in part', async () => {
    const chunks: TerminalChunk[] = [];
    const script = "process.stdout.write('ghp_A1b2C3d4E5f6G7h8'); setTimeout(() => process.stdout.write('I9j0K1l2M3n4O5p6Q7r8\\n'), 300);";
    const result = await new TerminalRunner().runStreaming(
      { kind: 'test', command: process.execPath, args: ['-e', script], cwd: tmpDir, reason: 'split secret', timeoutMs: 30_000 },
      tmpDir,
      (chunk) => {
        chunks.push(chunk);
      },
    );
    const live = chunks.map((chunk) => chunk.chunk).join('');
    expect(live).toContain('[REDACTED]');
    expect(live).not.toContain('ghp_A1b2');
    expect(live).not.toContain('I9j0K1l2');
    expect(result.output).not.toContain('ghp_A1b2');
  });

  it('still streams ordinary output as it is written', async () => {
    const chunks: TerminalChunk[] = [];
    await new TerminalRunner().runStreaming(
      { kind: 'test', command: process.execPath, args: ['-e', "process.stdout.write('building module one\\n'); setTimeout(() => process.stdout.write('done'), 300);"], cwd: tmpDir, reason: 'plain stream', timeoutMs: 30_000 },
      tmpDir,
      (chunk) => {
        chunks.push(chunk);
      },
    );
    expect(chunks[0]?.chunk).toBe('building module one\n');
  });
});

