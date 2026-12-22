import { PermissionManager } from '../permissionManager';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { savePausedPlanThread } from '../planThreadStore';
import { isValidationCommand } from '../completionEvidence';
import { Supervisor } from '../supervisor';
import { isRiskyTerminalCommand } from '../terminalPolicy';
import { overwriteTargets } from '../tools/terminalTools';
import { describe, expect, it } from 'vitest';
import { RepeatGuard } from '../repeatGuard';

describe('repeat guard keys (audit TL-4)', () => {
  it('treats a repeat with reworded justification as the same call', () => {
    const guard = new RepeatGuard();
    const output = 'same file contents';
    guard.record('read_file', { path: 'a.ts', reason: 'first wording' }, output, false);
    guard.record('read_file', { path: 'a.ts', reason: 'second wording' }, output, false);
    const third = guard.record('read_file', { path: 'a.ts', reason: 'third wording' }, output, false);
    expect(third).toBe('warn');
  });

  it('still tells apart calls whose real arguments differ', () => {
    const guard = new RepeatGuard();
    const output = 'same output';
    guard.record('read_file', { path: 'a.ts', startLine: 1 }, output, false);
    const second = guard.record('read_file', { path: 'a.ts', startLine: 2 }, output, false);
    expect(second).toBe('ok');
    expect(RepeatGuard.keyOf('read_file', { path: 'a.ts', reason: 'x' })).toBe(RepeatGuard.keyOf('read_file', { path: 'a.ts' }));
    expect(RepeatGuard.keyOf('read_file', { path: 'a.ts' })).not.toBe(RepeatGuard.keyOf('read_file', { path: 'b.ts' }));
  });
});

const cmd = (line: string) => {
  const [command = '', ...args] = line.split(/\s+/);
  return { command, args, cwd: '.', timeoutMs: 1000 } as never;
};

describe('shell audit: file writers and inline code (TM-8, TM-11)', () => {
  it('names the destination of cp and the operand of an in-place sed or perl', () => {
    expect(overwriteTargets('cp template.env data/sales.csv')).toContain('data/sales.csv');
    expect(overwriteTargets('sed -i s/a/b/ config.json')).toContain('config.json');
    expect(overwriteTargets('perl -pi -e s/a/b/ notes.txt')).toContain('notes.txt');
    expect(overwriteTargets('sed s/a/b/ config.json')).toEqual([]);
  });

  it('asks before inline perl and in-place edits, including combined flags', () => {
    expect(isRiskyTerminalCommand(cmd('perl -pe s/a/b/ notes.txt'), { modelIssued: true })).toBe(true);
    expect(isRiskyTerminalCommand(cmd('perl -i -p script.pl'), { modelIssued: true })).toBe(true);
  });
});


describe('supervisor summary (audit GM-2)', () => {
  it('does not claim validation passed when only the manual-review sentinel ran', () => {
    const verdict = new Supervisor().reconcile({
      ledgerSize: 1,
      coherence: [],
      validationRuns: [{ kind: 'typecheck', command: 'manual review', status: 'skipped', output: '', durationMs: 0 }],
      unresolvedEditFailures: '',
    } as never);
    expect(verdict.status).toBe('needs_review');
    expect(verdict.summary).not.toContain('validation green');
    expect(verdict.summary).toContain('No test or build command was detected');
  });
});


describe('validation command detection (audit GM-5)', () => {
  it('does not count a read-only command that names a check word', () => {
    expect(isValidationCommand('grep -n test src/app.ts')).toBe(false);
    expect(isValidationCommand('rg "lint" src')).toBe(false);
  });
  it('still counts real test and build runs', () => {
    expect(isValidationCommand('npm test')).toBe(true);
    expect(isValidationCommand('npx vitest run')).toBe(true);
    expect(isValidationCommand('/usr/bin/pytest -q')).toBe(true);
  });
});


describe('paused plan transcripts are redacted (audit MC-4)', () => {
  it('writes no secret value to the saved thread', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'plan-thread-'));
    // The test setup points the store at a shared folder; clear it so the thread lands in the project (audit PL-4).
    const previous = process.env.CODE_SPACE_PLAN_THREAD_DIR;
    delete process.env.CODE_SPACE_PLAN_THREAD_DIR;
    try {
      const secret = `sk-${'a1B2c3D4e5F6g7H8i9J0'}`;
      await savePausedPlanThread({
        sessionId: 'sess-mc4',
        prompt: 'plan it',
        messages: [{ role: 'tool', content: `the key is ${secret}` }],
        savedAt: Date.now(),
        root: dir,
      } as never);
      const saved = await readFile(path.join(dir, '.agent', 'plan-threads', 'sess-mc4.json'), 'utf8');
      expect(saved).not.toContain(secret);
      expect(() => JSON.parse(saved)).not.toThrow();
    } finally {
      if (previous !== undefined) process.env.CODE_SPACE_PLAN_THREAD_DIR = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });
});


describe('restore_checkpoint asks first (decision TL-3)', () => {
  const restore = { name: 'restore_checkpoint', riskLevel: 'medium', permission: 'approval_required' } as never;
  it('asks under auto_safe_tools and approval_required', () => {
    const manager = new PermissionManager();
    expect(manager.decide(restore, 'auto_safe_tools').permission).toBe('approval_required');
    expect(manager.decide(restore, 'approval_required').permission).toBe('approval_required');
  });
  it('runs without asking only at full local access', () => {
    expect(new PermissionManager().decide(restore, 'full_access_local').permission).toBe('auto');
  });
});

describe('an independent review that gives no verdict blocks the run (audit GM-6)', () => {
  const passingRun = { kind: 'test', command: 'npm run test', status: 'passed', exitCode: 0 } as never;
  it('needs review when the reviewer gave no verdict or failed', () => {
    const verdict = new Supervisor().reconcile({
      ledgerSize: 2,
      coherence: [],
      validationRuns: [passingRun],
      unresolvedEditFailures: '',
      reviewUnavailable: 'the reviewer recorded no verdict',
    });
    expect(verdict.status).toBe('needs_review');
    expect(verdict.blockers.join(' ')).toMatch(/did not return a verdict/);
  });
  it('stays verified when the review ran and passed', () => {
    const verdict = new Supervisor().reconcile({ ledgerSize: 2, coherence: [], validationRuns: [passingRun], unresolvedEditFailures: '' });
    expect(verdict.status).toBe('verified');
  });
});

describe('advisory helpers (audit GM-3)', () => {
  const passingRun = { kind: 'test', command: 'npm run test', status: 'passed', exitCode: 0 } as never;
  it('does not block when an advisory helper stopped at its limit', () => {
    const verdict = new Supervisor().reconcile({
      ledgerSize: 2,
      coherence: [],
      validationRuns: [passingRun],
      unresolvedEditFailures: '',
      subagentResults: [{ role: 'test-writer', summary: 'stopped', success: false, toolCalls: 16, advisory: true, limitReached: true }],
    });
    expect(verdict.blockers.join(' ')).not.toMatch(/Subagent\(s\) reported failure/);
  });
  it('blocks on a helper that writes, and names an advisory one that did not finish whatever its summary says (keyword-gate audit #2)', () => {
    const verdict = new Supervisor().reconcile({
      ledgerSize: 2,
      coherence: [],
      validationRuns: [passingRun],
      unresolvedEditFailures: '',
      subagentResults: [
        { role: 'test-writer', summary: 'the tests fail', success: false, toolCalls: 3 },
        { role: 'explorer', summary: 'Found a race in the write path; the fallback lock is unavailable.', success: false, toolCalls: 3, advisory: true },
      ],
    });
    expect(verdict.blockers.join(' ')).toMatch(/Subagent\(s\) reported failure: test-writer\./);
    expect(verdict.summary).toMatch(/Read-only helper\(s\) did not finish: explorer\./);
  });
});
