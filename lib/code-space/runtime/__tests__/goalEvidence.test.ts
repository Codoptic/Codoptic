import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GoalEvidence } from '../goalEvidence';

let dir: string;
const saved = process.env.CODOPTIC_STATE_DIR;
const goal = { sessionId: 's', createdAt: 1 };
const files = new Map<string, { afterContent: string }>();
beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-goal-evidence-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  files.clear();
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true });
});
const run = (command: string) => ({ name: 'run_command', input: { command } });
const read = (file: string) => ({ name: 'read_file', input: { path: file } });

describe("a goal's own record of what its tools returned", () => {
  it('still shows a proof from the first hour after hundreds of later calls and a restart', async () => {
    const first = await GoalEvidence.open(goal, files);
    first.note(run('node check-r3.mjs'), { content: 'R3 holds: 12 of 12' }, files);
    for (let index = 0; index < 300; index += 1) first.note(read(`src/${index}.ts`), { content: 'x'.repeat(4_000) }, files);
    await first.saved();
    const again = await GoalEvidence.open(goal, files);
    const text = again.text();
    expect(text).toContain('R3 holds: 12 of 12');
    expect(text).toContain('src/299.ts');
    expect(text.length).toBeLessThan(125_000);
    expect(text).toMatch(/^\(\d+ earlier calls are left out\.\)/);
    expect(text.indexOf('R3 holds')).toBeLessThan(text.indexOf('src/299.ts'));
    // Another goal in the same conversation starts with nothing.
    expect((await GoalEvidence.open({ ...goal, createdAt: 2 }, files)).text()).toBe('(The agent called no tools.)');
  });

  it('says which files changed after a call, and gives only the last answer of the same call', async () => {
    const evidence = await GoalEvidence.open(goal, files);
    evidence.note(run('npm test'), { content: '3 failed', isError: true }, files);
    files.set('a.ts', { afterContent: 'one' });
    evidence.note({ name: 'edit_file', input: { path: 'a.ts' } }, { content: 'Edited a.ts' }, files);
    evidence.note(run('npm test'), { content: 'all passed' }, files);
    expect(evidence.text()).not.toContain('3 failed');
    expect(evidence.text()).not.toContain('Files changed after');
    files.set('b.ts', { afterContent: 'two' });
    evidence.note({ name: 'edit_file', input: { path: 'b.ts' } }, { content: 'Edited b.ts' }, files);
    expect(evidence.text()).toContain('{"command":"npm test"}\n[Files changed after this call: b.ts]\nall passed');
    await evidence.saved();
  });

  it('counts new outcomes and changed files as progress, and not failures, repeats or other timings', async () => {
    const evidence = await GoalEvidence.open(goal, files);
    evidence.note(run('npm test'), { content: '10 passed in 1.2 s' }, files);
    const before = evidence.progress();
    for (const file of ['a.ts', 'b.ts', 'c.ts']) evidence.note({ name: 'edit_file', input: { path: file } }, { content: 'edit #2 has no replace string', isError: true }, files);
    evidence.note(run('npm test'), { content: '10 passed in 3.4 s' }, files);
    expect(evidence.progress()).toBe(before);
    files.set('a.ts', { afterContent: 'one' });
    evidence.note({ name: 'edit_file', input: { path: 'a.ts' } }, { content: 'Edited' }, files);
    expect(evidence.progress()).not.toBe(before);
    await evidence.saved();
    expect((await GoalEvidence.open(goal, files)).progress()).toBe(evidence.progress());
  });

  it('survives a line a crash cut short, and keeps the file to its owner', async () => {
    const evidence = await GoalEvidence.open(goal, files);
    evidence.note(run('a'), { content: 'kept' }, files);
    await evidence.saved();
    const folder = path.join(dir, '_goals', 'evidence');
    const file = path.join(folder, (await readdir(folder))[0]!);
    await appendFile(file, '{"n":2,"at":');
    expect((await GoalEvidence.open(goal, files)).text()).toContain('kept');
    expect((await stat(file)).mode & 0o077).toBe(0);
    expect(await readFile(file, 'utf8')).toContain('kept');
  });
});

describe("the goal's files on disk", () => {
  it('lists what is there now, says which is empty, and leaves out what is gone', async () => {
    const root = path.join(dir, 'project');
    await mkdir(path.join(root, 'test'), { recursive: true });
    await writeFile(path.join(root, 'test/a.test.js'), 'one\ntwo\n');
    await writeFile(path.join(root, 'test/b.test.js'), '');
    const evidence = GoalEvidence.unkept();
    expect(evidence.filesOnDisk()).toBeUndefined();
    await evidence.noteFiles(root, new Map());
    expect(evidence.filesOnDisk()).toBeUndefined();
    const made = new Map(['test/a.test.js', 'test/b.test.js', 'gone.js'].map((name) => [name, { afterContent: 'x' }]));
    const mark = evidence.mark();
    await evidence.noteFiles(root, made);
    expect(evidence.filesOnDisk()).toBe('test/a.test.js (2 lines)\ntest/b.test.js (empty)');
    expect(evidence.ranSince(mark)).toBe(false);
    // The agent's own words in a command are not Codoptic's listing.
    evidence.note({ name: 'run_command', input: { command: 'echo x' } }, { content: 'test/c.test.js (9 lines)' }, made);
    expect(evidence.filesOnDisk()).not.toContain('c.test.js');
  });
});

describe('a line quoted as run output', () => {
  it('takes several lines of one run as a quote, never lines of two runs, and a short part only as a whole line', async () => {
    const evidence = await GoalEvidence.open({ sessionId: 'quote-lines', createdAt: 4 }, files);
    evidence.note(run('npm test'), { content: 'Exit code 0\n$ npm test\ntests 9\nsuites 0\npass 9\nfail 0\nok' }, files);
    evidence.note(run('node list.mjs'), { content: 'Exit code 0\n$ node list.mjs\nFirst item' }, files);
    expect(evidence.printed('tests 9\npass 9\nfail 0')).toBe(true);
    expect(evidence.printed('tests 9\nFirst item')).toBe(false);
    expect(evidence.printed('tests 9\nok')).toBe(true);
    expect(evidence.printed('tests 9\nas')).toBe(false);
    await evidence.saved();
  });

  it('proves nothing any more once a file changed after the run that printed it', async () => {
    const evidence = await GoalEvidence.open({ sessionId: 'quote-stale', createdAt: 5 }, files);
    evidence.note(run('npm test'), { content: 'Exit code 0\n$ npm test\npass 9' }, files);
    expect(evidence.proves('pass 9')).toEqual({ command: JSON.stringify({ command: 'npm test' }), output: 'pass 9' });
    expect(evidence.proves('pass 8')).toBeNull();
    evidence.note({ name: 'edit_file', input: { path: 'late.ts' } }, { content: 'Edited.' }, new Map([...files, ['late.ts', { afterContent: 'x' }]]) as never);
    expect(evidence.printed('pass 9')).toBe(true);
    expect(evidence.proves('pass 9')).toBeNull();
    await evidence.saved();
  });

  it('counts only when a run printed it, not when it was sent, echoed, read or reported by a helper', async () => {
    const evidence = await GoalEvidence.open({ sessionId: 'quote', createdAt: 2 }, files);
    evidence.note(run('node report.mjs --format json'), { content: 'Exit code 0 · 12ms\n$ node report.mjs --format json\nTotal:   230\n  north: 150' }, files);
    evidence.note(read('notes.txt'), { content: 'prints {"total":230}' }, files);
    evidence.note({ name: 'spawn_subagent', input: { task: 'try it' } }, { content: 'It printed {"total":230}.' }, files);
    expect(evidence.printed('Total: 230')).toBe(true);
    expect(evidence.printed('{"total":230}')).toBe(false);
    expect(evidence.printed('node report.mjs --format json')).toBe(false);
    expect(evidence.printed('Exit code 0')).toBe(false);
    await evidence.saved();
  });
});
