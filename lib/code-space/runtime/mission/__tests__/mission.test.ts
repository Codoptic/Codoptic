import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { createGoal, loadGoal, updateGoal } from '../../goalStore';
import { isDeniedWritePath } from '../../protectedPaths';
import type { CodeAgentContext } from '../../tools/context';
import { missionTool } from '../../tools/missionTools';
import { readMission } from '../document';
import { Mission } from '../mission';
import { ValidationRunner } from '../../validationRunner';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn(), chatTurnWithToolsStream: vi.fn() }));

let dir: string;
let root: string;
let ctx: CodeAgentContext;
const saved = process.env.CODOPTIC_STATE_DIR;
const pkg = (scripts: Record<string, string>) => writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts }));
const file = async () => path.join(root, '.codoptic/missions', (await readdir(path.join(root, '.codoptic/missions')))[0]!);
const page = async () => readFile(await file(), 'utf8');

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-mission-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  ctx = { root, runId: 'r', ledger: new Map(), emit: async () => undefined } as unknown as CodeAgentContext;
  vi.mocked(chatTurnWithTools).mockReset().mockResolvedValue({ text: '', stopReason: 'tool_use', toolCalls: [{ id: '1', name: 'goal_checklist', input: { items: ['Doubling works', 'It is documented'] } }] } as never);
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function open(doneWhen?: string[], prompt = 'Make doubling work') {
  const request = { sessionId: 's', projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: prompt }], mode: 'code', model: 'm', providerId: 'openai', openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [] } as never;
  if (!(await loadGoal('s'))) await createGoal({ condition: 'Make doubling work\nand document it.', maxMs: 1e9, root, request });
  const goal = (await updateGoal('s', (record) => void (record.runId = 'r')))!;
  return (ctx.mission = await Mission.open(ctx, goal, { session: { id: 'openai', model: 'm' } as never, prompt, doneWhen }));
}
const use = (input: Record<string, unknown>) => missionTool({ id: '1', name: 'mission', input }, ctx);

describe('a mission', () => {
  it('is written into the project before the work: the goal, what counts as done, and the checks', async () => {
    await pkg({ test: 'exit 0', lint: 'exit 0' });
    await open(['Doubling  WORKS', 'Zero is handled']);
    expect(await page()).toContain(`# Mission: Make doubling work`);
    expect(await page()).toContain('> Make doubling work\n> and document it.');
    // What the agent names is added to what the person's words ask for, and nothing twice.
    expect(readMission(await page())).toEqual({ doneWhen: ['Doubling works', 'It is documented', 'Zero is handled'], checks: ['npm run lint', 'npm run test'], outOfScope: [] });
    expect(isDeniedWritePath('.codoptic/missions/a.md')).toBe(true);
    // Opened again after a restart, it is the same mission.
    await open();
    expect(await readdir(path.join(root, '.codoptic/missions'))).toHaveLength(1);
    expect(vi.mocked(chatTurnWithTools)).toHaveBeenCalledTimes(1);
  });

  it('runs every check, says what fails, and does not run them twice on the same project', async () => {
    await pkg({ test: 'echo boom && exit 1', lint: 'echo tidy >> ran.txt' });
    const mission = await open();
    const outcome = await mission.check('a');
    expect(outcome.failed).toEqual(['npm run test']);
    expect(outcome.problem).toContain('boom');
    await mission.check('a');
    expect(await readFile(path.join(root, 'ran.txt'), 'utf8')).toBe('tidy\n');
    await mission.round({ met: false, unmet: [2], reason: 'The tests fail.' });
    const text = await page();
    expect(text).toContain('- [x] R1. Doubling works');
    expect(text).toContain('- [ ] R2. It is documented');
    expect(text).toMatch(/- \[x\] `npm run lint` \(passed/);
    expect(text).toMatch(/- \*\*1\*\* .*1 of 2 shown, failed `npm run test`, 0 files changed so far\. The tests fail\./);
  });

  it('counts a check that ends well with failing tests, or with none, as failing', async () => {
    await pkg({ test: "printf 'ℹ tests 2\\nℹ fail 1\\n'" });
    const mission = await open();
    expect((await mission.check('a')).failed).toEqual(['npm run test']);
    await pkg({ test: "printf 'ℹ tests 0\\n'" });
    expect((await mission.check('b')).failed).toEqual(['npm run test']);
  });

  it('does not count a check that was not run as passed', async () => {
    await pkg({ test: 'exit 0' });
    const mission = await open();
    const spy = vi.spyOn(ValidationRunner.prototype, 'runValidationCommands').mockResolvedValue([{ command: 'bash -c npm run test', kind: 'script', status: 'skipped', output: 'Command requires explicit approval: npm run test', durationMs: 0 }]);
    const outcome = await mission.check('a');
    expect(outcome.failed).toEqual(['npm run test']);
    expect(outcome.problem).toContain('could not be run');
    spy.mockResolvedValue([]);
    expect((await mission.check('b')).failed).toEqual(['npm run test']);
    spy.mockRestore();
  });

  it('notices when the work makes a check easier, and takes a change by someone else as it is', async () => {
    await pkg({ test: 'exit 1' });
    const mission = await open();
    await pkg({ test: 'exit 0' });
    ctx.ledger.set('package.json', { beforeContent: '', afterContent: '', existedBefore: true } as never);
    expect((await mission.check('a')).problem).toMatch(/put back|was agreed when it ran `exit 1`/);
    expect(JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).scripts.test).toBe('exit 1');
    ctx.ledger.clear();
    await pkg({ test: 'exit 0' });
    expect(await mission.check('b')).toMatchObject({ problem: '', failed: [] });
  });

  it('freezes a file a check reads, refuses a change, and puts it back after a command', async () => {
    await writeFile(path.join(root, 'check.js'), 'process.exit(1)\n');
    const mission = await open();
    await use({ do: 'check', text: 'node check.js' });
    expect(await mission.holds('check.js')).toBe(true);
    await writeFile(path.join(root, 'check.js'), 'process.exit(0)\n');
    ctx.ledger.set('check.js', { beforeContent: 'process.exit(1)\n', afterContent: 'process.exit(0)\n', existedBefore: true } as never);
    expect(await mission.guard()).toContain('check.js');
    expect(await readFile(path.join(root, 'check.js'), 'utf8')).toBe('process.exit(1)\n');
    expect((await mission.check('a')).failed).toEqual(['node check.js']);
  });

  it('lets the agent add but not take away, and puts back what a command changed', async () => {
    const mission = await open();
    expect((await use({ do: 'done_when', text: 'Negative numbers work' })).content).toContain('R3');
    expect((await use({ do: 'check', text: 'echo `date`' })).isError).toBe(true);
    await use({ do: 'check', text: 'test -f done.txt' });
    expect((await use({ do: 'remove', text: 'R1' })).isError).toBe(true);
    expect((await mission.check('a')).failed).toEqual(['test -f done.txt']);
    const before = await page();
    await writeFile(await file(), before.replace('- [ ] R1. Doubling works\n', ''));
    expect(await mission.guard()).toContain('it was put back');
    expect(await page()).toBe(before);
    expect(await mission.guard()).toBeNull();
    ctx.isSubagent = true;
    expect((await use({ do: 'done_when', text: 'x' })).isError).toBe(true);
  });

  it('follows what the person changes in the file, and tells the agent once', async () => {
    const mission = await open();
    await use({ do: 'check', text: 'exit 1' });
    const text = await page();
    await writeFile(await file(), text.replace('- [ ] R2. It is documented', '- [ ] R2. It is documented in Vietnamese').replace(/- \[ \] `exit 1`/, '- `exit 0`').replace('Nothing named.', '- The website'));
    expect((await mission.check('a')).failed).toEqual([]);
    const news = mission.takeNews();
    expect(news).toContain('- Done when: It is documented in Vietnamese');
    expect(news).toContain('Taken out:\n- Done when: It is documented\n- Check: exit 1');
    expect(mission.takeNews()).toBe('');
    expect(await loadGoal('s')).toMatchObject({ checklist: ['Doubling works', 'It is documented in Vietnamese'], mission: { checks: [{ command: 'exit 0', by: 'person' }], outOfScope: ['The website'] } });
    // A file nobody can read any more changes nothing.
    await writeFile(await file(), 'gone');
    await mission.check('b');
    expect((await loadGoal('s'))!.checklist).toHaveLength(2);
  });

  it('asks whether the person wants passing tests once per goal, and keeps the answer', async () => {
    await pkg({ test: "echo 'error: boom' && exit 1" });
    ctx.ledger.set('notes.txt', { beforeContent: '', afterContent: 'x\n', existedBefore: false } as never);
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: '', stopReason: 'tool_use', toolCalls: [{ id: '2', name: 'passing_tests_asked', input: { asks: true, quote: 'Make the tests pass.' } }] } as never);
    const mission = await open(undefined, 'Make the tests pass.');
    await mission.check('a');
    await mission.check('b');
    const asks = vi.mocked(chatTurnWithTools).mock.calls.filter((call) => JSON.stringify(call[2] ?? '').includes('passing_tests_asked'));
    expect(asks).toHaveLength(1);
    expect((await loadGoal('s'))!.mission!.askedTests).toEqual({ asks: true, quote: 'Make the tests pass.' });
  });

  it('is not met while something found on the way is still open, and forces no further look', async () => {
    const mission = await open();
    await use({ do: 'found', text: 'Doubling a string gives NaN' });
    expect(await mission.before()).toContain('- Doubling a string gives NaN');
    expect((await use({ do: 'drop', text: 'string gives NaN' })).isError).toBe(true);
    await use({ do: 'done', text: 'string gives NaN' });
    expect(await mission.before()).toBeNull();
  });

  it('does not count a test run that skipped every test as passed, and says so', async () => {
    await pkg({ test: "printf 'Tests  3 skipped (3)\\n'" });
    const mission = await open();
    const outcome = await mission.check('a');
    expect(outcome.failed).toEqual([]);
    expect(outcome.problem).toBe('');
    expect(outcome.shows).toEqual(['npm run test']);
    expect(await page()).toMatch(/`npm run test` \(not run/);
  });

  it('still counts a run where some tests passed and one was skipped', async () => {
    await pkg({ test: "printf 'Tests  2 passed | 1 skipped (3)\\n'" });
    const mission = await open();
    expect(await mission.check('a')).toMatchObject({ failed: [], shows: [] });
  });

  it('excuses a failure that was there before the goal, and lists it, when the person did not ask for passing tests', async () => {
    await pkg({ test: "echo 'error: boom' && exit 1" });
    ctx.ledger.set('notes.txt', { beforeContent: '', afterContent: 'x\n', existedBefore: false } as never);
    const mission = await open();
    const outcome = await mission.check('a');
    expect(outcome.failed).toEqual([]);
    expect(outcome.problem).toBe('');
    expect(outcome.excused).toEqual(['npm run test']);
  });

  it('does not read a description of the past run as a demand for passing tests', async () => {
    await pkg({ test: "echo 'error: boom' && exit 1" });
    ctx.ledger.set('notes.txt', { beforeContent: '', afterContent: 'x\n', existedBefore: false } as never);
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: '', stopReason: 'tool_use', toolCalls: [{ id: '2', name: 'passing_tests_asked', input: { asks: true, quote: 'The previous run passed all the tests' } }] } as never);
    const mission = await open(undefined, 'The previous run passed all the tests, so keep that behaviour.');
    const outcome = await mission.check('a');
    expect(outcome.askedForTests).toBe(false);
    expect(outcome.failed).toEqual([]);
    expect(outcome.excused).toEqual(['npm run test']);
  });

  it('counts the same failure when the person asked for the tests to pass', async () => {
    await pkg({ test: "echo 'error: boom' && exit 1" });
    ctx.ledger.set('notes.txt', { beforeContent: '', afterContent: 'x\n', existedBefore: false } as never);
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: '', stopReason: 'tool_use', toolCalls: [{ id: '2', name: 'passing_tests_asked', input: { asks: true, quote: 'Make the tests pass.' } }] } as never);
    const mission = await open(undefined, 'Make the tests pass.');
    const outcome = await mission.check('a');
    expect(outcome.failed).toEqual(['npm run test']);
    expect(outcome.problem).toContain('the request asks for it to pass, so fixing it is part of this goal');
    // Said beside it, "not caused by them" read as permission to leave it.
    expect(outcome.problem).not.toContain('not caused by them');
    expect(outcome.problem).toContain('error: boom');
    expect(outcome.excused).toEqual([]);
  });
});
