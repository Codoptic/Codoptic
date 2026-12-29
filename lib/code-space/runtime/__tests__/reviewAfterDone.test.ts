import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskReviewer } from '@/lib/code-space/runtime/codeReview';

let root: string;
let state: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'codoptic-after-root-'));
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-after-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  spawnSync('git', ['init', '-q'], { cwd: root });
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-q', '-m', 'init'], { cwd: root });
  writeFileSync(path.join(root, 'rows.ts'), 'export const rows = 1;\n');
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(root, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

describe('a review hands over to what follows it', () => {
  it('runs afterDone once the review has finished, and not when it fails', async () => {
    const { startReview, loadReview } = await import('@/lib/code-space/runtime/codeReview');
    const ask: AskReviewer = async ({ tool }) => (tool.name === 'report_findings'
      ? ({ findings: [{ title: 'Off by one', problem: 'p', severity: 'high', file: 'rows.ts', line: 1 }] } as never)
      : ({ rulings: [{ finding: 1, real: true, reason: 'ok' }] } as never));
    let seenState: string | undefined;
    const afterDone = vi.fn(async (id: string) => {
      seenState = (await loadReview(id))!.state;
    });
    const session = { id: 'freerouter', model: 'm', apiKey: 'local' } as never;
    const started = await startReview({ projectRoot: root, projectName: 'app', source: { kind: 'uncommitted' }, session, fixOnFinish: true, afterDone }, ask);
    writeFileSync(path.join(root, 'rows.ts'), 'export const rows = 2;\n');
    await started.finished;
    expect(afterDone).toHaveBeenCalledWith(started.review.id);
    expect(seenState).toBe('done');

    const failing = await startReview({ projectRoot: root, projectName: 'app', source: { kind: 'uncommitted' }, session, afterDone }, async () => { throw new Error('model down'); });
    await failing.finished;
    expect(afterDone).toHaveBeenCalledTimes(1);
  });
});
