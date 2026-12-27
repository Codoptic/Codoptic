import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ run: null as null | Record<string, unknown> }));
vi.mock('@/lib/code-space/runtime/runIndex', async (original) => ({ ...(await original<object>()), readRunRecord: async (id: string) => (m.run?.runId === id ? m.run : null) }));
vi.mock('../inbox', () => ({ isLive: () => false }));
const start = vi.hoisted(() => vi.fn());
vi.mock('@/lib/code-space/runtime/agentRuntime', () => ({ AgentRuntime: class { run = start; } }));

const { saveContinuation } = await import('@/lib/code-space/runtime/sessionContinuation');
const { ensureAgentStateExcluded } = await import('@/lib/code-space/runtime/localGitExclude');
const { readPlanVersions, recordPlanVersion } = await import('@/lib/code-space/runtime/planVersions');
const { startSessionCopy, finishSessionCopy, mergedSince } = await import('@/lib/code-space/runtime/sessionCopy');
const { act: doAct } = await import('../actions');
const { copyOf, planOf } = await import('../planAndCopy');

const git = (root: string, ...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=T', '-c', 'user.email=t@t.invalid', ...args], { encoding: 'utf8' }).trim();
const requestId = 'press-0001';
let root = '';
let session = '';
beforeEach(() => {
  process.env.CODOPTIC_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'plan-state-'));
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'plan-')));
  session = `session:${Math.random()}`;
  start.mockReset().mockImplementation(async (_request: unknown, emit: (event: unknown) => void) => emit({ type: 'structured_event', event: { type: 'run.created', runId: 'run:new' } }));
  m.run = { runId: 'r1', sessionId: session, projectRoot: root, mode: 'plan', state: 'done', startedAt: 1 };
});
const save = (more: object = {}, planPath?: string) => saveContinuation('r1', { sessionId: session, projectName: 'p', projectRoot: root, mode: 'plan', providerId: 'freerouter', messages: [{ role: 'user', content: 'Add login' }], ...more } as never, [], planPath);
const started = () => start.mock.calls[0]![0] as { mode: string; planRevision?: unknown; messages: Array<{ content: string }> };

describe('a plan on the phone', () => {
  const place = async (name: string, text: string, more: object = {}) => {
    mkdirSync(path.join(root, '.agent/plans'), { recursive: true });
    writeFileSync(path.join(root, '.agent/plans', name), text);
    await recordPlanVersion(root, session, { filePath: `.agent/plans/${name}`, createdAt: 5, ...more });
  };

  it('shows the newest version with its steps, and an earlier one when asked', async () => {
    await place('one.md', '# Login\n### Add a form\n### Check it');
    await place('two.md', '# Login\n### Add a form', { comments: 'Drop the check' });
    expect(await planOf('r1')).toMatchObject({ version: 2, steps: [{ index: 0, title: 'Add a form' }], versions: [{ version: 1 }, { version: 2, asked: 'Drop the check' }] });
    expect((await planOf('r1', 1))?.steps).toHaveLength(2);
    expect(await planOf('r1', 9)).toBeNull();
  });

  it('does not read a file outside the plan folder', async () => {
    writeFileSync(path.join(root, 'secret.md'), 'canary');
    await place('one.md', 'x');
    symlinkSync('../../secret.md', path.join(root, '.agent/plans/link.md'));
    await recordPlanVersion(root, session, { filePath: '.agent/plans/link.md', createdAt: 6 });
    expect(await planOf('r1')).toBeNull();
  });

  it('sends one comment with its step, and several as one request', async () => {
    await place('one.md', '### Add a form\n### Check it');
    await save({}, '.agent/plans/one.md');
    expect(await doAct({ do: 'revise', requestId, runId: 'r1', version: 1, comments: [{ step: 1, text: 'Use Playwright' }] }, null)).toMatchObject({ ok: true, runId: 'run:new' });
    expect(started()).toMatchObject({ mode: 'plan', planRevision: { basePlanPath: '.agent/plans/one.md', comments: 'Use Playwright', stepIndex: 1, stepTitle: 'Check it' } });
    start.mockClear();
    await save({}, '.agent/plans/one.md');
    await doAct({ do: 'revise', requestId, runId: 'r1', version: 1, comments: [{ step: 0, text: 'Smaller' }, { text: 'No new packages' }] }, null);
    expect(started().planRevision).toEqual({ basePlanPath: '.agent/plans/one.md', comments: '- Step "Add a form": Smaller\n- Whole plan: No new packages' });
  });

  it('refuses comments on a version that is not the newest', async () => {
    await place('one.md', 'a');
    await place('two.md', 'b');
    await save({}, '.agent/plans/two.md');
    expect(await doAct({ do: 'revise', requestId, runId: 'r1', version: 1, comments: [{ text: 'x' }] }, null)).toMatchObject({ ok: false, code: 'moved_on' });
    expect(start).not.toHaveBeenCalled();
  });

  it('builds the newest version when the last run changed nothing in it', async () => {
    await place('one.md', 'a');
    await save();
    expect(await doAct({ do: 'build', requestId, runId: 'r1' }, null)).toMatchObject({ ok: true });
    expect(started().mode).toBe('code');
    expect(started().messages.at(-1)!.content).toContain('.agent/plans/one.md');
  });

  it('says so when there is no plan, and the session can still go on', async () => {
    await save();
    expect(await doAct({ do: 'build', requestId, runId: 'r1' }, null)).toMatchObject({ ok: false, said: 'There is no plan to build in this conversation.' });
    expect(await doAct({ do: 'say', requestId, runId: 'r1', text: 'Go on' }, null)).toMatchObject({ ok: true });
  });
});

describe('a plan made in the session’s own copy', () => {
  it('is still there after the copy is tidied away, and its private records stay off the branch', async () => {
    git(root, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(root, 'a.txt'), 'one\n');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'first');
    const made = startSessionCopy(root, session, 'Plan it');
    if (!made.ok) throw new Error(made.reason);
    const copy = made.copy.path;
    await ensureAgentStateExcluded(copy);
    mkdirSync(path.join(copy, '.agent/plans'), { recursive: true });
    writeFileSync(path.join(copy, '.agent/plans/one.md'), '### Add a form');
    await recordPlanVersion(copy, session, { filePath: '.agent/plans/one.md', createdAt: 5 });
    expect(finishSessionCopy(root, made.copy, 'Plan it')).toMatchObject({ removed: true, files: ['.agent/plans/one.md'] });
    expect(git(root, 'log', '--all', '--name-only', '--format=')).not.toContain('plan-threads');
    expect(git(root, 'status', '--porcelain')).toBe('');
    m.run = { ...m.run, projectRoot: copy, homeRoot: root, ownCopy: true };
    expect(await planOf('r1')).toMatchObject({ text: '### Add a form', steps: [{ title: 'Add a form' }] });
    const again = startSessionCopy(root, session);
    expect(again.ok && existsSync(path.join(again.copy.path, '.agent/plans/one.md'))).toBe(true);
    expect(again.ok && (await readPlanVersions(again.copy.path, session))).toHaveLength(1);
  });

  it('keeps private records off the branch even when git was never told to ignore them', async () => {
    git(root, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(root, 'a.txt'), 'one\n');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'first');
    const made = startSessionCopy(root, session, 'Plan it');
    if (!made.ok) throw new Error(made.reason);
    await recordPlanVersion(made.copy.path, session, { filePath: '.agent/plans/one.md', createdAt: 5 });
    writeFileSync(path.join(made.copy.path, 'a.txt'), 'two\n');
    expect(finishSessionCopy(root, made.copy, 'Plan it')).toMatchObject({ removed: true, files: ['a.txt'] });
  });
});

describe('a copy of the project on the phone', () => {
  const makeCopy = async (text: string, loose = false) => {
    git(root, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(root, 'a.txt'), 'one\n');
    writeFileSync(path.join(root, '.gitignore'), 'loose.txt\n');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'first');
    const made = startSessionCopy(root, session, 'Change a');
    if (!made.ok) throw new Error(made.reason);
    writeFileSync(path.join(made.copy.path, 'a.txt'), text);
    // Git ignores it, so ending the run keeps the folder for it.
    if (loose) writeFileSync(path.join(made.copy.path, 'loose.txt'), 'x');
    finishSessionCopy(made.mainRoot, made.copy, 'Change a');
    m.run = { ...m.run, mode: 'code', projectRoot: made.copy.path, ownCopy: true };
    await save({ mode: 'code', ownCopy: true });
    return made.copy.path;
  };

  it('shows what is on the branch and merges it into the one it came from', async () => {
    await makeCopy('two\n');
    expect(await copyOf('r1')).toMatchObject({ into: 'main', files: [{ path: 'a.txt', added: 1, removed: 1 }] });
    expect(await doAct({ do: 'copy', requestId, runId: 'r1', to: 'merge' }, null)).toMatchObject({ ok: true, said: 'Merged into main.' });
    expect(mergedSince(root, session, Date.now() - 60_000)).toBe(true);
    expect(mergedSince(root, session, Date.now() + 60_000)).toBe(false);
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('two\n');
  });

  it('names a conflict and leaves the project as it was', async () => {
    await makeCopy('two\n');
    writeFileSync(path.join(root, 'a.txt'), 'three\n');
    git(root, 'commit', '-qam', 'other');
    expect(await doAct({ do: 'copy', requestId, runId: 'r1', to: 'merge' }, null)).toMatchObject({ ok: false, code: 'conflict' });
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('three\n');
  });

  it('asks before deleting work that is only in the copy, and keeps the branch', async () => {
    const copy = await makeCopy('two\n', true);
    expect(await doAct({ do: 'copy', requestId, runId: 'r1', to: 'delete' }, null)).toMatchObject({ ok: false, code: 'would_lose', said: expect.stringContaining('loose.txt') });
    expect(existsSync(copy)).toBe(true);
    expect(await doAct({ do: 'copy', requestId, runId: 'r1', to: 'delete', force: true }, null)).toMatchObject({ ok: true });
    expect(existsSync(copy)).toBe(false);
    expect((await copyOf('r1'))?.folder).toBe(false);
  });
});
