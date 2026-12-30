import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  // Seen under load: Stop ended with the first reviewer that noticed it, and one still at work wrote into the audit carried on after it.
  it('has nobody still at work once it has stopped', async () => {
    const { startAudit } = await import('@/lib/code-space/runtime/securityAudit');
    const { stopReview } = await import('@/lib/code-space/runtime/codeReview');
    let atWork = 0;
    let most = 0;
    let id = '';
    const slow: AskReviewer = async ({ tool, signal }) => {
      atWork += 1;
      const turn = atWork;
      most = Math.max(most, atWork);
      try {
        // The first waits until another is at work as well, then stops the audit.
        if (turn === 1) await vi.waitFor(() => expect(most).toBeGreaterThan(1), { timeout: 5_000 });
        if (turn === 1) stopReview(id);
        // The first notices the stop at once, the others only when their reply has arrived.
        if (turn > 1) await new Promise((resolve) => setTimeout(resolve, 120));
        signal.throwIfAborted();
        return tool.name === 'report_findings' ? ({ findings: [] } as never) : ({ rulings: [] } as never);
      } finally {
        atWork -= 1;
      }
    };
    const started = await startAudit({ projectRoot: root, projectName: 'app', scope: [], session }, slow);
    id = started.review.id;
    await started.finished;
    expect(most).toBeGreaterThan(1);
    expect(atWork).toBe(0);
  });
});

describe('audit fixes from review', () => {
  it('never reads through a link that leaves the project, and says so under Not looked at', async () => {
    const { startAudit } = await import('@/lib/code-space/runtime/securityAudit');
    const { loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const outside = mkdtempSync(path.join(os.tmpdir(), 'codoptic-audit-outside-'));
    writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-CONTENT-123\n');
    symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'src/leak.ts'));
    const seen: string[] = [];
    const watching: AskReviewer = async ({ tool, task }) => {
      seen.push(task);
      return tool.name === 'report_findings' ? ({ findings: [] } as never) : ({ rulings: [] } as never);
    };
    const started = await startAudit({ projectRoot: root, projectName: 'app', scope: [], session }, watching);
    await started.finished;
    expect(seen.some((task) => task.includes('OUTSIDE-CONTENT-123'))).toBe(false);
    const done = await loadReview(started.review.id);
    expect(done!.audit!.notLookedAt.join(' ')).toContain('src/leak.ts');
    rmSync(outside, { recursive: true, force: true });
  });

  it('refuses a scope folder that is a link out of the project', async () => {
    const { startAudit } = await import('@/lib/code-space/runtime/securityAudit');
    const outside = mkdtempSync(path.join(os.tmpdir(), 'codoptic-audit-outdir-'));
    writeFileSync(path.join(outside, 'x.ts'), 'export {}\n');
    symlinkSync(outside, path.join(root, 'linked'));
    await expect(startAudit({ projectRoot: root, projectName: 'app', scope: ['linked'], session }, reviewer(bySource))).rejects.toThrow(/outside the project/);
    rmSync(outside, { recursive: true, force: true });
  });

  it('keeps two different problems that name the same line', async () => {
    const { startAudit } = await import('@/lib/code-space/runtime/securityAudit');
    const { loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const two = reviewer((task) => (task.includes('src/api/route.ts')
      ? [
        { title: 'Request value run as a command', problem: 'a', severity: 'high', file: 'src/api/route.ts', line: 3, evidence: '  return exec(name);' },
        { title: 'Missing length limit', problem: 'b', severity: 'medium', file: 'src/api/route.ts', line: 3, evidence: '  return exec(name);' },
      ]
      : []));
    const started = await startAudit({ projectRoot: root, projectName: 'app', scope: ['src/api'], session }, two);
    await started.finished;
    const done = await loadReview(started.review.id);
    const titles = done!.findings.map((item) => item.title);
    expect(titles).toContain('Request value run as a command');
    expect(titles).toContain('Missing length limit');
  });

  it('keeps a finding the checker ruled out, with its reason, under ruled out', async () => {
    const { startAudit } = await import('@/lib/code-space/runtime/securityAudit');
    const { loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const steered: AskReviewer = async ({ tool, task }) => (tool.name === 'report_findings'
      ? ({ findings: bySource(task) } as never)
      : ({ rulings: Array.from({ length: [...task.matchAll(/^Finding (\d+) /gm)].length }, (_, n) => ({ finding: n + 1, real: false, reason: 'The comment says it is validated; the code does not check it.' })) } as never));
    const started = await startAudit({ projectRoot: root, projectName: 'app', scope: [], session }, steered);
    await started.finished;
    const done = await loadReview(started.review.id);
    const ruledOut = done!.findings.filter((item) => item.ruling === 'dismissed');
    expect(ruledOut.length).toBeGreaterThan(0);
    expect(ruledOut[0]!.reason).toContain('does not check');
  });

  it('keeps a dismissal for the same finding after its line moves, but not for another place with the same title', async () => {
    const { startAudit, dismissFinding } = await import('@/lib/code-space/runtime/securityAudit');
    const { loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const handler = (line: number, body: string) => reviewer((task) => (task.includes('src/api/route.ts')
      ? [{ title: 'Missing auth check', problem: 'p', severity: 'high', file: 'src/api/route.ts', line, evidence: body }]
      : []));
    const first = await startAudit({ projectRoot: root, projectName: 'app', scope: ['src/api'], session }, handler(2, '  const name = req.body.name;'));
    await first.finished;
    const at = (await loadReview(first.review.id))!.findings.findIndex((item) => item.title === 'Missing auth check');
    await dismissFinding(first.review.id, at, 'Public endpoint.');
    const moved = await startAudit({ projectRoot: root, projectName: 'app', scope: ['src/api'], session }, handler(9, '  const name = req.body.name;'));
    await moved.finished;
    const movedFinding = (await loadReview(moved.review.id))!.findings.find((item) => item.title === 'Missing auth check');
    expect(movedFinding!.dismissed?.reason).toBe('Public endpoint.');
    const other = await startAudit({ projectRoot: root, projectName: 'app', scope: ['src/api'], session }, handler(2, '  const other = req.body.other;'));
    await other.finished;
    const otherFinding = (await loadReview(other.review.id))!.findings.find((item) => item.title === 'Missing auth check');
    expect(otherFinding!.dismissed).toBeUndefined();
  });

  it('caps the dismissal list, and drops entries whose file is gone', async () => {
    const { startAudit, dismissFinding, auditMemory } = await import('@/lib/code-space/runtime/securityAudit');
    const { loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const started = await startAudit({ projectRoot: root, projectName: 'app', scope: [], session }, reviewer(bySource));
    await started.finished;
    const at = (await loadReview(started.review.id))!.findings.findIndex((item) => item.part === 'secrets');
    const memoryId = (await import('node:crypto')).createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 12);
    const now = Date.now();
    const many = Array.from({ length: 600 }, (_, n) => ({ key: `old${n}`, title: 't', file: n === 0 ? 'gone/deleted.ts' : 'src/config.ts', reason: 'r', at: now - n }));
    await auditMemory.create({ id: memoryId, createdAt: now, updatedAt: now, pid: process.pid, projectRoot: root, dismissed: many });
    await dismissFinding(started.review.id, at, 'Test key.');
    const kept = await auditMemory.load(memoryId);
    expect(kept!.dismissed.length).toBeLessThanOrEqual(500);
    expect(kept!.dismissed.some((item) => item.file === 'gone/deleted.ts')).toBe(false);
  });
});
