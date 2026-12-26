import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IntegrationVerifier } from '../integrationVerifier';
import { progressiveOrder } from '../validationRunner';
import type { TerminalCommand } from '../terminalPolicy';
import type { TerminalRunner } from '../terminalRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-verifier-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// Hermetic terminal: pretend git diff is unavailable so we test syntax findings deterministically.
const fakeTerminal = { run: async () => ({ command: 'git diff', status: 'failed' as const, output: '', durationMs: 0 }) } as unknown as TerminalRunner;

function entry(afterContent: string): LedgerEntry {
  return { beforeContent: '', afterContent, deleted: false, existedBefore: false };
}

function makeContext(ledger: Map<string, LedgerEntry>): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-1',
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async () => {},
    ledger,
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: fakeTerminal,
  };
}

describe('IntegrationVerifier.reviewDiffCoherence', () => {
  it('flags a syntactically broken edited file and passes a clean one', async () => {
    const ledger = new Map<string, LedgerEntry>([
      ['bad.json', entry('{ "x": ')],
      ['good.ts', entry('export const x = 1;\n')],
    ]);
    const verifier = new IntegrationVerifier();
    const report = await verifier.reviewDiffCoherence(makeContext(ledger));

    expect(report.findings.some((finding) => finding.path === 'bad.json' && finding.kind === 'syntax')).toBe(true);
    expect(report.findings.some((finding) => finding.path === 'good.ts')).toBe(false);
  });
});

describe('progressiveOrder', () => {
  it('orders structural gates before behavioral gates before build', () => {
    const cmd = (kind: TerminalCommand['kind']): TerminalCommand => ({ kind, command: kind, args: [], reason: kind });
    const ordered = progressiveOrder([cmd('build'), cmd('test'), cmd('lint'), cmd('typecheck'), cmd('syntax')]);
    expect(ordered.map((command) => command.kind)).toEqual(['syntax', 'typecheck', 'lint', 'test', 'build']);
  });
});

describe('fail-fast validation', () => {
  it('does not run e2e or build after a syntax failure', async () => {
    const { ValidationRunner } = await import('../validationRunner');
    const calls: string[] = [];
    const terminal = {
      runStreaming: async (command: { kind: string; command: string }) => {
        calls.push(command.kind);
        return { command: command.command, status: command.kind === 'syntax' ? 'failed' : 'passed', output: 'syntax failed', durationMs: 1 };
      },
    };
    const runner = new ValidationRunner(terminal as never);
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fail-fast-'));
    try {
      const results = await runner.runValidationCommands(tmp, 'run-ff', [
        { kind: 'syntax', command: 'syntax', args: [], reason: 'syntax', timeoutMs: 1000 },
        { kind: 'e2e', command: 'e2e', args: [], reason: 'e2e', timeoutMs: 1000 },
        { kind: 'build', command: 'build', args: [], reason: 'build', timeoutMs: 1000 },
      ]);
      expect(calls).toEqual(['syntax']);
      expect(results.map((result) => result.kind)).toEqual(['syntax']);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('IntegrationVerifier missing_in_diff (audit L12)', () => {
  /** A terminal that answers git status / check-ignore from a script. */
  function gitTerminal(changed: string[], ignored: string[] = []): TerminalRunner {
    return {
      run: async (command: TerminalCommand) => {
        const args = command.args ?? [];
        if (args[0] === 'status') return { command: 'git status', status: 'passed' as const, output: changed.map((file) => ` M ${file}`).join('\n'), durationMs: 0 };
        if (args[0] === 'check-ignore') return { command: 'git check-ignore', status: (ignored.includes(args[args.length - 1] ?? '') ? 'passed' : 'failed') as 'passed' | 'failed', output: '', durationMs: 0 };
        return { command: 'git diff', status: 'passed' as const, output: '', durationMs: 0 };
      },
    } as unknown as TerminalRunner;
  }

  const edited = (): LedgerEntry => ({ beforeContent: 'a', afterContent: 'b', deleted: false, existedBefore: true });

  it('flags an edited file that git does not report as changed', async () => {
    const ctx = { ...makeContext(new Map([['src/a.ts', edited()]])), terminal: gitTerminal(['src/other.ts']) };
    const report = await new IntegrationVerifier().reviewDiffCoherence(ctx);
    expect(report.findings.map((finding) => finding.kind)).toContain('missing_in_diff');
  });

  it('is quiet when the agent committed its edit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'committed-'));
    writeFileSync(join(root, 'a.ts'), 'b');
    const ctx = { ...makeContext(new Map([['a.ts', edited()]])), root, terminal: gitTerminal([]) };
    expect((await new IntegrationVerifier().reviewDiffCoherence(ctx)).findings).toEqual([]);
    writeFileSync(join(root, 'a.ts'), 'something else');
    expect((await new IntegrationVerifier().reviewDiffCoherence(ctx)).findings).toHaveLength(1);
  });

  it('is quiet when git lists the file, when the edit was reverted, or when the file is git-ignored', async () => {
    const listed = { ...makeContext(new Map([['src/a.ts', edited()]])), terminal: gitTerminal(['src/a.ts']) };
    expect((await new IntegrationVerifier().reviewDiffCoherence(listed)).findings).toEqual([]);
    const reverted = { ...makeContext(new Map([['src/a.ts', { beforeContent: 'a', afterContent: 'a', deleted: false, existedBefore: true }]])), terminal: gitTerminal([]) };
    expect((await new IntegrationVerifier().reviewDiffCoherence(reverted)).findings).toEqual([]);
    const ignored = { ...makeContext(new Map([['dist/out.js', edited()]])), terminal: gitTerminal([], ['dist/out.js']) };
    expect((await new IntegrationVerifier().reviewDiffCoherence(ignored)).findings).toEqual([]);
  });

  it('reads the first status line even after the terminal trimmed its leading space', async () => {
    const trimmed = {
      run: async (command: TerminalCommand) =>
        command.args?.[0] === 'status'
          ? { command: 'git status', status: 'passed' as const, output: 'M README.md\n M bin/report.mjs\n?? test/new.test.mjs', durationMs: 0 }
          : { command: 'git', status: 'failed' as const, output: '', durationMs: 0 },
    } as unknown as TerminalRunner;
    const ledger = new Map([['README.md', edited()], ['bin/report.mjs', edited()], ['test/new.test.mjs', { ...edited(), existedBefore: false }]]);
    const ctx = { ...makeContext(ledger), terminal: trimmed };
    expect((await new IntegrationVerifier().reviewDiffCoherence(ctx)).findings).toEqual([]);
  });

  it('asserts nothing outside a usable git work tree', async () => {
    const ctx = makeContext(new Map([['src/a.ts', edited()]]));
    expect((await new IntegrationVerifier().reviewDiffCoherence(ctx)).findings).toEqual([]);
  });
});
