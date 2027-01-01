import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as board } from '@/app/api/code-space/board/route';
import { POST as compare } from '@/app/api/code-space/comparisons/route';
import { GET as tryDiff, POST as actOnComparison } from '@/app/api/code-space/comparisons/[id]/route';
import { POST as review } from '@/app/api/code-space/reviews/route';
import { DELETE as stopReview } from '@/app/api/code-space/reviews/[id]/route';
import { RunRecorder } from '@/lib/code-space/runtime/runIndex';

const made: string[] = [];
let root = '';

const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd });
const folder = (): string => {
  const dir = mkdtempSync(path.join(process.cwd(), '.tmp-runs-routes-'));
  made.push(dir);
  return dir;
};
const post = (body: unknown) => new Request('http://127.0.0.1/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const model = { providerId: 'freerouter', model: 'fr-code', apiKey: 'test-key' };

beforeAll(() => {
  vi.stubEnv('CODOPTIC_STATE_DIR', folder());
  root = folder();
  git(root, 'init', '-q');
  writeFileSync(path.join(root, 'a.js'), 'export const a = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'init');
});
afterAll(() => {
  vi.unstubAllEnvs();
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

describe('the run board routes', () => {
  it('answers with empty lists and no run limit when nothing has happened', async () => {
    const body = (await (await board()).json()) as { runs: unknown[]; comparisons: unknown[]; reviews: unknown[]; slots: { used: number; limit: number | null } };
    expect(body.runs).toEqual([]);
    expect(body.comparisons).toEqual([]);
    expect(body.reviews).toEqual([]);
    expect(body.slots.used).toBe(0);
    expect(body.slots.limit).toBeNull();
  });

  it('refuses a comparison with one model, and one where no edit could be made', async () => {
    const base = { projectRoot: root, projectName: 'p', task: 'do it' };
    expect((await compare(post({ ...base, models: [model] }))).status).toBe(400);
    const suggest = await compare(post({ ...base, models: [model, model], autonomy: 'suggest_only' }));
    expect(suggest.status).toBe(400);
    expect(((await suggest.json()) as { error: string }).error).toContain('Confirm');
  });

  it('refuses a model address that points somewhere it may not', async () => {
    const bad = { ...model, endpoint: 'http://169.254.169.254/latest' };
    const res = await compare(post({ projectRoot: root, projectName: 'p', task: 'do it', models: [model, bad] }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('endpoint');
  });

  it('says there is nothing to review when no file differs, and what is wrong with a bad request', async () => {
    const clean = await review(post({ projectRoot: root, projectName: 'p', source: { kind: 'uncommitted' }, model }));
    expect(clean.status).toBe(400);
    expect(((await clean.json()) as { error: string }).error).toContain('nothing to review');
    expect((await review(post({ projectRoot: root, source: { kind: 'pull_request', number: -1 } }))).status).toBe(400);
  });

  it('refuses a folder that is off limits', async () => {
    const res = await review(post({ projectRoot: '/', projectName: 'p', source: { kind: 'uncommitted' }, model }));
    expect(res.status).toBe(400);
  });

  it('answers 404 for a comparison or review that does not exist', async () => {
    expect((await tryDiff(new Request('http://127.0.0.1/api?try=0'), params('nope'))).status).toBe(404);
    expect((await actOnComparison(post({ action: 'discard' }), params('../../etc'))).status).toBe(404);
    expect((await stopReview(new Request('http://127.0.0.1/api', { method: 'DELETE' }), params('nope'))).status).toBe(404);
  });
  it('lists an improve round under its goal, with its round number and a run id the Runs page opens (V2 point 5)', async () => {
    await new RunRecorder({ runId: 'run:round-two', sessionId: 'goal-one-try-2', projectRoot: root, projectName: 'p', mode: 'code', request: '[improve round 2]\nMake the count faster.', improveGoal: 'goal-one' }).close(true);
    const body = (await (await board()).json()) as { runs: Array<{ runId: string; name: string; round?: number; improveGoal?: string }> };
    const row = body.runs.find((run) => run.runId === 'run:round-two');
    expect(row?.name).toBe('Round 2 · improve goal');
    expect(row?.round).toBe(2);
    expect(row?.improveGoal).toBe('goal-one');
  });
});
