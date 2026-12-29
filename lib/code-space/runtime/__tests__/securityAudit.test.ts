import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AskReviewer } from '@/lib/code-space/runtime/codeReview';

const SECRET = 'sk-TESTVALUE0123456789abcdefghij';
const session = { id: 'freerouter', model: 'test-model', apiKey: 'local', endpoint: undefined } as never;
let root: string;
let state: string;

function project() {
  root = mkdtempSync(path.join(os.tmpdir(), 'codoptic-audit-root-'));
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-audit-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  spawnSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(path.join(root, 'src/api'), { recursive: true });
  writeFileSync(path.join(root, 'src/api/route.ts'), 'export async function POST(req) {\n  const name = req.body.name;\n  return exec(name);\n}\n');
  writeFileSync(path.join(root, 'src/config.ts'), `export const key = "${SECRET}";\n`);
  writeFileSync(path.join(root, 'src/blob.bin'), Buffer.from([0, 1, 2, 3]));
  writeFileSync(path.join(root, 'package.json'), '{"dependencies":{"x":"git+https://example.invalid/x.git"}}\n');
}

/** A reviewer that finds one problem in the files it is shown, and a checker that calls every finding real. */
function reviewer(findingsFor: (task: string) => Array<Record<string, unknown>>, extra?: (ctx: { signal: AbortSignal }) => void): AskReviewer {
  return async ({ tool, task, signal }) => {
    extra?.({ signal });
    signal.throwIfAborted();
    if (tool.name === 'report_findings') return { findings: findingsFor(task) } as never;
    const count = [...task.matchAll(/^Finding (\d+) /gm)].length;
    return { rulings: Array.from({ length: count }, (_, n) => ({ finding: n + 1, real: true, reason: 'Followed the code.' })) } as never;
  };
}

const bySource = (task: string) => {
  const found: Array<Record<string, unknown>> = [];
  if (task.includes('src/config.ts')) found.push({ title: 'Key written into code', problem: `The key "${SECRET}" is in the file, and so is "hunter2hunter2".`, severity: 'high', file: 'src/config.ts', line: 1, evidence: `export const key = "${SECRET}";` });
  if (task.includes('src/api/route.ts')) found.push({ title: 'Request value run as a command', problem: 'req.body.name goes to exec.', severity: 'high', file: 'src/api/route.ts', line: 3, suggestion: 'Check the value first.', evidence: '  return exec(name);' });
  return found;
};

beforeEach(() => project());
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(root, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

describe('a security audit', () => {
  it('works through the parts, shows only what the checker confirms, and never a secret value', async () => {
    const { startAudit } = await import('@/lib/code-space/runtime/securityAudit');
    const { loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const started = await startAudit({ projectRoot: root, projectName: 'app', scope: [], session }, reviewer(bySource));
    expect(started.review.audit!.parts.map((part) => part.name)).toContain('Secrets in code');
    await started.finished;
    const done = await loadReview(started.review.id);
    expect(done!.state).toBe('done');
    expect(done!.audit!.parts.every((part) => part.state === 'done')).toBe(true);
    const secret = done!.findings.find((item) => item.part === 'secrets');
    expect(secret).toBeDefined();
    expect(secret!.evidence).toBe('Value hidden: src/config.ts:1');
    expect(JSON.stringify(done)).not.toContain(SECRET);
    expect(JSON.stringify(done)).not.toContain('hunter2hunter2');
    expect(secret!.problem).toContain('[value hidden]');
    expect(done!.findings.find((item) => item.part === 'entry' || item.part === 'input')!.evidence).toContain('exec(name)');
    expect(done!.audit!.notLookedAt.join(' ')).toContain('vulnerability database');
    expect(done!.audit!.notLookedAt.join(' ')).toContain('binary');
  });

  it('leaves out a finding the checker did not rule on, and says so', async () => {
    const { startAudit } = await import('@/lib/code-space/runtime/securityAudit');
    const { loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const unchecked: AskReviewer = async ({ tool, task }) => (tool.name === 'report_findings' ? ({ findings: bySource(task) } as never) : ({ rulings: [] } as never));
    const started = await startAudit({ projectRoot: root, projectName: 'app', scope: [], session }, unchecked);
    await started.finished;
    const done = await loadReview(started.review.id);
    expect(done!.findings).toHaveLength(0);
    expect(done!.audit!.notLookedAt.join(' ')).toMatch(/could not be checked, so (it is|they are) not shown/);
  });

  it('limits the audit to the folders chosen', async () => {
    const { startAudit } = await import('@/lib/code-space/runtime/securityAudit');
    const started = await startAudit({ projectRoot: root, projectName: 'app', scope: ['src/api'], session }, reviewer(bySource));
    await started.finished;
    const { loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const done = await loadReview(started.review.id);
    expect(done!.files).toEqual(['src/api/route.ts']);
    expect(done!.findings.some((item) => item.file === 'src/config.ts')).toBe(false);
    expect(done!.audit!.notLookedAt.join(' ')).toContain('Only the folders src/api were read');
  });

  it('marks each finding as new or still, lists what is gone, and keeps a dismissal for the next audit', async () => {
    const { startAudit, dismissFinding } = await import('@/lib/code-space/runtime/securityAudit');
    const { loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const first = await startAudit({ projectRoot: root, projectName: 'app', scope: [], session }, reviewer(bySource));
    await first.finished;
    const { loadReview: load0 } = await import('@/lib/code-space/runtime/codeReview');
    const firstDone = await load0(first.review.id);
    const secretAt = firstDone!.findings.findIndex((item) => item.part === 'secrets');
    const dismissed = await dismissFinding(first.review.id, secretAt, 'Only a test key.');
    expect(dismissed).toEqual({ ok: true });
    const second = await startAudit({ projectRoot: root, projectName: 'app', scope: [], session }, reviewer((task) => bySource(task).filter((item) => item.file !== 'src/api/route.ts')));
    await second.finished;
    const now = await loadReview(second.review.id);
    expect(now!.findings.every((item) => item.change === 'still')).toBe(true);
    expect(now!.findings.find((item) => item.part === 'secrets')!.dismissed?.reason).toBe('Only a test key.');
    expect(now!.findings.find((item) => item.part === 'secrets')!.unticked).toBe(true);
    expect(now!.audit!.gone.map((item) => item.file)).toEqual(['src/api/route.ts']);
  });

  it('can be stopped, and carries on from the parts it has not finished', async () => {
    const { startAudit, resumeAudit } = await import('@/lib/code-space/runtime/securityAudit');
    const { loadReview, stopReview } = await import('@/lib/code-space/runtime/codeReview');
    const stopAt: { id?: string } = {};
    let calls = 0;
    const stopping: AskReviewer = async ({ tool, task, signal }) => {
      calls += 1;
      if (calls === 1 && stopAt.id) stopReview(stopAt.id);
      signal.throwIfAborted();
      return tool.name === 'report_findings' ? ({ findings: bySource(task) } as never) : ({ rulings: [{ finding: 1, real: true, reason: 'ok' }, { finding: 2, real: true, reason: 'ok' }] } as never);
    };
    const started = await startAudit({ projectRoot: root, projectName: 'app', scope: [], session }, stopping);
    stopAt.id = started.review.id;
    await started.finished;
    const halted = await loadReview(started.review.id);
    expect(halted!.state).toBe('stopped');
    const carried = await resumeAudit(started.review.id, { session }, reviewer(bySource));
    expect(carried.ok).toBe(true);
    if (carried.ok) await carried.finished;
    const after = await loadReview(started.review.id);
    expect(after!.state).toBe('done');
    expect(after!.audit!.parts.every((part) => part.state === 'done')).toBe(true);
  });
});
