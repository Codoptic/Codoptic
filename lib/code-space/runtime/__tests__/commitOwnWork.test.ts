import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { forgetConversationRecords } from '../conversationRecord';
import { claimAsRun } from './conversationFixtures';

// git_commit takes only what this conversation changed. Every case uses real git in a temp folder and the real write tools
// (edit_file, run_command), so the ledger and the record are filled the way a run fills them.

let root: string;
let other: string;
let stateDir: string;

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
const headFiles = (cwd = root) => git(cwd, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort();
const headSubject = (cwd = root) => git(cwd, 'log', '-1', '--format=%s').trim();
const status = (cwd = root) => git(cwd, 'status', '--porcelain', '--untracked-files=all');
const commitCount = (cwd = root) => Number(git(cwd, 'rev-list', '--count', 'HEAD').trim());

function contextFor(dir: string, sessionId: string, runId: string, extra: Partial<CodeAgentContext> = {}): CodeAgentContext {
  return {
    root: dir,
    runId,
    projectId: 'proj-own-work',
    sessionId,
    autonomy: 'full_access_local',
    emit: () => {},
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(['kept.js', 'gone.js', 'old.js', 'person.js', 'mine.js']),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    userRequest: 'Fix the module.',
    scratchFiles: new Set(),
    ...extra,
  } as unknown as CodeAgentContext;
}

const run = (command: string): ToolCall => ({ id: 'cmd', name: 'run_command', input: { command } });
const commit = (message: string, input: Record<string, unknown> = {}): ToolCall => ({ id: 'commit', name: 'git_commit', input: { message, ...input } });
const edit = (file: string, search: string, replace: string): ToolCall => ({ id: 'edit', name: 'edit_file', input: { edits: [{ path: file, search, replace, reason: 'test' }] } });

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'own-work-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  // Under the working folder: the edit tool refuses /var, where the system temp folder is.
  root = await mkdtemp(path.join(process.cwd(), '.tmp-own-work-'));
  git(root, 'init', '-q', '-b', 'main');
  for (const [file, text] of [['kept.js', 'module.exports = 1;\n'], ['old.js', 'old\n'], ['gone.js', 'gone\n'], ['person.js', 'person base\n'], ['mine.js', 'mine base\n']] as const) {
    await writeFile(path.join(root, file), text, 'utf8');
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  other = await mkdtemp(path.join(process.cwd(), '.tmp-own-work-extra-'));
  git(other, 'init', '-q', '-b', 'main');
  await writeFile(path.join(other, 'lib.js'), 'lib 1\n', 'utf8');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'lib base');
});

afterEach(async () => {
  forgetConversationRecords();
  await rm(root, { recursive: true, force: true });
  await rm(other, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
});

describe('git_commit takes the conversation\'s own changes', () => {
  it('two conversations in one folder: each commits only its own files, and names the other\'s', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const b = contextFor(root, 'conv-b', 'run-b');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await executor.execute(run("printf 'other\\n' > other.js"), b);

    const fromA = await executor.execute(commit('conversation a'), a);
    expect(fromA.isError).toBeFalsy();
    expect(headFiles()).toEqual(['kept.js']);
    expect(fromA.content).toMatch(/Left out.*other\.js/);
    expect(status()).toContain('other.js');

    const fromB = await executor.execute(commit('conversation b'), b);
    expect(fromB.isError).toBeFalsy();
    expect(headFiles()).toEqual(['other.js']);
  });

  it('never takes a file the person had changed before the conversation edited it', async () => {
    await writeFile(path.join(root, 'person.js'), 'person draft, not saved yet\n', 'utf8');
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('person.js', 'person draft, not saved yet', 'agent change'), a);
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);

    const result = await executor.execute(commit('ordinary commit'), a);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toEqual(['kept.js']);
    expect(result.content).toMatch(/Left out.*person\.js/);
    expect(status()).toContain('person.js');
  });

  it('commits an ordinary change made by edit_file', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 3;'), a);
    const result = await executor.execute(commit('bump the constant'), a);
    expect(result.isError).toBeFalsy();
    expect(headSubject()).toBe('bump the constant');
    expect(await readFile(path.join(root, 'kept.js'), 'utf8')).toBe('module.exports = 3;\n');
    expect(git(root, 'show', 'HEAD:kept.js')).toBe('module.exports = 3;\n');
    expect(status()).toBe('');
  });

  it('commits a file a shell command rewrote (a formatter or generator)', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(run("printf 'module.exports = 9;\\n' > kept.js"), a);
    const result = await executor.execute(commit('regenerate'), a);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toEqual(['kept.js']);
    expect(status()).toBe('');
  });

  it('commits a file a shell command created and one it deleted', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(run("printf 'new\\n' > made.js && rm gone.js"), a);
    const result = await executor.execute(commit('add made, drop gone'), a);
    expect(result.isError).toBeFalsy();
    const tree = git(root, 'ls-tree', '--name-only', 'HEAD').split('\n');
    expect(tree).toContain('made.js');
    expect(tree).not.toContain('gone.js');
    expect(status()).toBe('');
  });

  it('commits a rename made by a shell command, both its old and new name', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(run('mv old.js renamed.js'), a);
    const result = await executor.execute(commit('rename old to renamed'), a);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toContain('renamed.js');
    expect(headFiles()).not.toContain('old.js');
    expect(status()).toBe('');
  });

  it('a second run in the same conversation still commits the first run\'s files', async () => {
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 4;'), contextFor(root, 'conv-a', 'run-1'));
    const second = contextFor(root, 'conv-a', 'run-2');
    const result = await executor.execute(commit('from the second run'), second);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toEqual(['kept.js']);
  });

  it('after a restart, the conversation still commits its own files', async () => {
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 5;'), contextFor(root, 'conv-a', 'run-1'));
    forgetConversationRecords();
    const result = await executor.execute(commit('after restart'), contextFor(root, 'conv-a', 'run-2'));
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toEqual(['kept.js']);
  });

  it('a second commit takes the later edits to a file committed earlier', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    expect((await executor.execute(commit('first'), a)).isError).toBeFalsy();
    await executor.execute(edit('kept.js', 'module.exports = 2;', 'module.exports = 3;'), a);
    const second = await executor.execute(commit('second'), a);
    expect(second.isError).toBeFalsy();
    expect(headSubject()).toBe('second');
    expect(git(root, 'show', 'HEAD:kept.js')).toBe('module.exports = 3;\n');
  });

  it('during a merge, takes every changed file, as a merge is finished whole', async () => {
    await writeFile(path.join(root, 'person.js'), 'person unsaved\n', 'utf8');
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 6;'), a);
    writeFileSync(path.join(root, '.git', 'MERGE_HEAD'), `${git(root, 'rev-parse', 'HEAD').trim()}\n`, 'utf8');
    const result = await executor.execute(commit('finish merge'), a);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toContain('person.js');
    expect(headFiles()).toContain('kept.js');
  });

  it('commits everything when the person asked for everything, and not otherwise', async () => {
    await writeFile(path.join(root, 'person.js'), 'person unsaved\n', 'utf8');
    const executor = new ToolExecutor();
    const asked = contextFor(root, 'conv-a', 'run-a', { userRequest: 'Commit everything in the folder.' });
    const result = await executor.execute(commit('everything', { all: true }), asked);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toContain('person.js');
    expect(status()).toBe('');
  });

  it('keeps the person\'s own change when "all" is set without the person asking for it', async () => {
    await writeFile(path.join(root, 'person.js'), 'person unsaved\n', 'utf8');
    const a = contextFor(root, 'conv-a', 'run-a', { userRequest: 'Commit this.' });
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 7;'), a);
    const result = await executor.execute(commit('this only', { all: true }), a);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toEqual(['kept.js']);
    expect(status()).toContain('person.js');
  });

  it('an explicit list is committed as given', async () => {
    await writeFile(path.join(root, 'person.js'), 'person unsaved\n', 'utf8');
    const executor = new ToolExecutor();
    const result = await executor.execute(commit('person file', { files: ['person.js'] }), contextFor(root, 'conv-a', 'run-a'));
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toEqual(['person.js']);
  });

  it('with nothing of its own changed, says so and names what it left out', async () => {
    await writeFile(path.join(root, 'person.js'), 'person unsaved\n', 'utf8');
    const before = commitCount();
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    // A plain result, not an error: it says what changed and how to commit it on purpose, so the next call can succeed.
    const result = await executor.execute(commit('nothing of mine'), a);
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/not its own work/);
    expect(result.content).toMatch(/person\.js/);
    expect(result.content).toMatch(/list these files in files/);
    expect(commitCount()).toBe(before);
    const named = await executor.execute(commit('the person asked for it', { files: ['person.js'] }), a);
    expect(named.isError).toBeFalsy();
    expect(headFiles()).toEqual(['person.js']);
  });

  it('an added folder that is its own repository: commits there, and names the project folder left alone', async () => {
    const a = contextFor(root, 'conv-a', 'run-a', { extraDirs: [other] });
    const executor = new ToolExecutor();
    // Written to the added repository as an edit would record it. (edit_file with an absolute path into an added folder
    // fails in this harness before any commit; see the report. The commit path is what this test checks.)
    await writeFile(path.join(other, 'lib.js'), 'lib 2\n', 'utf8');
    a.ledger.set(path.join(other, 'lib.js'), { beforeContent: 'lib 1\n', afterContent: 'lib 2\n', deleted: false, existedBefore: true });
    await writeFile(path.join(root, 'person.js'), 'person unsaved\n', 'utf8');
    const result = await executor.execute(commit('lib change'), a);
    expect(result.isError).toBeFalsy();
    expect(headSubject(other)).toBe('lib change');
    expect(git(other, 'show', 'HEAD:lib.js')).toBe('lib 2\n');
    expect(status(other)).toBe('');
    expect(result.content).toMatch(/Left out.*person\.js/);
  });

  it('an added folder the conversation did not change is named, not committed', async () => {
    const a = contextFor(root, 'conv-a', 'run-a', { extraDirs: [other] });
    const executor = new ToolExecutor();
    await writeFile(path.join(other, 'lib.js'), 'lib someone else\n', 'utf8');
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 8;'), a);
    const before = commitCount(other);
    const result = await executor.execute(commit('root only'), a);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toEqual(['kept.js']);
    expect(commitCount(other)).toBe(before);
    expect(result.content).toMatch(/Left out.*lib\.js/);
  });

  it('a file changed again after the conversation wrote it is left out and named', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await writeFile(path.join(root, 'kept.js'), 'module.exports = 2;\nsomeone added this\n', 'utf8');
    const result = await executor.execute(commit('after outside edit'), a);
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/kept\.js/);
    expect(result.content).toMatch(/changed after this conversation last wrote it, by a background command or someone else/);
    expect(commitCount()).toBe(1);
  });

  // Everyday cases from the review. Each one fails on the commit before the record was made to follow the person's own commits.
  it('a file committed by hand, then edited again by the conversation, is committed', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    git(root, 'add', 'kept.js');
    git(root, 'commit', '-q', '-m', 'hand commit');
    await executor.execute(edit('kept.js', 'module.exports = 2;', 'module.exports = 3;'), a);
    const result = await executor.execute(commit('second change'), a);
    expect(result.isError).toBeFalsy();
    expect(git(root, 'show', 'HEAD:kept.js')).toBe('module.exports = 3;\n');
    expect(headSubject()).toBe('second change');
  });

  it('two conversations running commands at the same time: a file both wrote is left out of both, and named', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const b = contextFor(root, 'conv-b', 'run-b');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    const running = executor.execute(run('sleep 1'), a);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await executor.execute(edit('mine.js', 'mine base', 'mine from the other chat'), b);
    await running;

    const fromA = await executor.execute(commit('conversation a'), a);
    expect(fromA.content).toMatch(/mine\.js/);
    expect(headFiles()).toEqual(['kept.js']);
    const fromB = await executor.execute(commit('conversation b'), b);
    expect(fromB.content).toMatch(/mine\.js/);
    expect(headFiles()).toEqual(['kept.js']);
    expect(status()).toContain('mine.js');
  });

  it('a line someone else writes between two of the conversation\'s edits to a file is not committed', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await writeFile(path.join(root, 'kept.js'), 'module.exports = 2;\nsomeone else added this\n', 'utf8');
    await executor.execute(edit('kept.js', 'module.exports = 2;', 'module.exports = 4;'), a);
    const result = await executor.execute(commit('two edits'), a);
    expect(result.content).toMatch(/kept\.js/);
    expect(commitCount()).toBe(1);
    expect(git(root, 'show', 'HEAD:kept.js')).toBe('module.exports = 1;\n');
    expect(status()).toContain('kept.js');
  });

  it('under core.autocrlf, a file checked out with CRLF line endings is committed once the conversation edits it', async () => {
    // Git stores LF; the working copy holds CRLF, as a checkout with autocrlf gives. The file is clean to git.
    git(root, 'config', 'core.autocrlf', 'true');
    await writeFile(path.join(root, 'kept.js'), 'module.exports = 1;\r\n', 'utf8');
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(run("printf 'module.exports = 2;\\r\\n' > kept.js"), a);
    const result = await executor.execute(commit('crlf file'), a);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toEqual(['kept.js']);
    expect(status()).toBe('');
  });

  it('"fix all the failing tests, then commit" with all set commits the conversation\'s files, not the person\'s', async () => {
    await writeFile(path.join(root, 'person.js'), 'person half-written\n', 'utf8');
    const a = contextFor(root, 'conv-a', 'run-a', { userRequest: 'Fix all the failing tests, then commit.' });
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    const result = await executor.execute(commit('fix the tests', { all: true }), a);
    expect(result.isError).toBeFalsy();
    expect(headFiles()).toEqual(['kept.js']);
    expect(status()).toContain('person.js');
  });

  it('a commit of three hundred new files, changed and committed again, is done in a few seconds', async () => {
    const dir = path.join(root, 'many');
    await mkdir(dir, { recursive: true });
    const names = Array.from({ length: 300 }, (_, i) => `many/file${i}.txt`);
    for (const name of names) await writeFile(path.join(root, name), `line ${name}\n`, 'utf8');
    const a = contextFor(root, 'conv-a', 'run-a');
    claimAsRun(a, root, names);
    const executor = new ToolExecutor();
    const started = Date.now();
    const first = await executor.execute(commit('add many files'), a);
    expect(first.isError).toBeFalsy();
    for (const name of names) await writeFile(path.join(root, name), `changed ${name}\n`, 'utf8');
    claimAsRun(a, root, names);
    const second = await executor.execute(commit('change many files'), a);
    expect(second.isError).toBeFalsy();
    const seconds = (Date.now() - started) / 1000;
    process.stdout.write(`\nthree hundred files: commit, change and commit again took ${seconds.toFixed(1)} s\n`);
    expect(seconds).toBeLessThan(20);
    expect(headFiles().filter((file) => file.startsWith('many/'))).toHaveLength(300);
  }, 60_000);
});

// Scenarios from review: ordinary work the conversation must commit. Each fails on the commit before the review fixes.
describe('ordinary work of this conversation is committed', () => {
  const mineOne = 'mine one\n';
  const headText = (file: string) => git(root, 'show', `HEAD:${file}`);

  it('A: two edits to one file, then one commit', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('mine.js', 'mine base', 'mine one'), a);
    await executor.execute(edit('mine.js', 'mine one', 'mine two'), a);
    const result = await executor.execute(commit('two edits'), a);
    expect(result.content).not.toMatch(/someone else|had changed it before/);
    expect(result.isError).toBeFalsy();
    expect(headText('mine.js')).toBe('mine two\n');
  });

  it('B: the same two edits in two runs of one conversation', async () => {
    const executor = new ToolExecutor();
    await executor.execute(edit('mine.js', 'mine base', 'mine one'), contextFor(root, 'conv-a', 'run-1'));
    const second = contextFor(root, 'conv-a', 'run-2');
    await executor.execute(edit('mine.js', 'mine one', 'mine two'), second);
    const result = await executor.execute(commit('two runs'), second);
    expect(result.content).not.toMatch(/someone else|had changed it before/);
    expect(result.isError).toBeFalsy();
    expect(headText('mine.js')).toBe('mine two\n');
  });

  it('C: the main agent edits, a helper of the same conversation edits the same file, then the main agent commits', async () => {
    const executor = new ToolExecutor();
    const main = contextFor(root, 'conv-a', 'run-main');
    await executor.execute(edit('mine.js', 'mine base', 'mine one'), main);
    const helper = contextFor(root, 'conv-a', 'run-helper', { isSubagent: true } as Partial<CodeAgentContext>);
    await executor.execute(edit('mine.js', 'mine one', 'mine two'), helper);
    await executor.execute(run('echo hi'), main);
    const result = await executor.execute(commit('main and helper'), main);
    expect(result.content).not.toMatch(/someone else|had changed it before/);
    expect(result.isError).toBeFalsy();
    expect(headText('mine.js')).toBe('mine two\n');
  });

  it('D: an edit, a new branch made with git checkout, another edit, then commit', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('mine.js', 'mine base', 'mine one'), a);
    await executor.execute(run('git checkout -q -b feature'), a);
    await executor.execute(edit('mine.js', 'mine one', 'mine two'), a);
    const result = await executor.execute(commit('on a branch'), a);
    expect(result.content).not.toMatch(/someone else|had changed it before/);
    expect(result.isError).toBeFalsy();
    expect(headText('mine.js')).toBe('mine two\n');
  });

  it('E: a command that rewrites a recorded file runs while another command of the conversation starts', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('mine.js', 'mine base', 'mine one'), a);
    const slow = executor.execute(run("printf 'mine two\\n' > mine.js; sleep 1"), a);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await executor.execute(run('echo hi'), a);
    await slow;
    const result = await executor.execute(commit('slow command'), a);
    expect(result.content).not.toMatch(/someone else|had changed it before/);
    expect(result.isError).toBeFalsy();
    expect(headText('mine.js')).toBe('mine two\n');
  });

  it('F: a helper\'s slow command rewrites a recorded file while the main agent edits another file', async () => {
    const executor = new ToolExecutor();
    const main = contextFor(root, 'conv-a', 'run-main');
    await executor.execute(edit('mine.js', 'mine base', 'mine one'), main);
    const helper = contextFor(root, 'conv-a', 'run-helper', { isSubagent: true } as Partial<CodeAgentContext>);
    const slow = executor.execute(run("printf 'mine two\\n' > mine.js; sleep 1"), helper);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), main);
    await slow;
    const result = await executor.execute(commit('helper and main'), main);
    expect(result.content).not.toMatch(/someone else|had changed it before/);
    expect(result.isError).toBeFalsy();
    expect(headText('mine.js')).toBe('mine two\n');
    expect(headText('kept.js')).toBe('module.exports = 2;\n');
  });

  it('G: an edit, git stash, git stash pop, then commit', async () => {
    git(root, 'config', 'user.name', 't');
    git(root, 'config', 'user.email', 't@example.com');
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await executor.execute(run('git stash -q'), a);
    await executor.execute(run('git stash pop -q'), a);
    const result = await executor.execute(commit('after stash'), a);
    expect(result.content).not.toMatch(/someone else|had changed it before/);
    expect(result.isError).toBeFalsy();
    expect(headText('kept.js')).toBe('module.exports = 2;\n');
  });

  it('a call that throws still ends its count, so the outside check works again for later calls', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    // A call whose tool cannot run: it ends with an error, and must not leave the conversation marked as busy.
    await executor.execute(run('echo never'), { ...a, terminal: undefined } as unknown as CodeAgentContext).catch(() => undefined);
    await writeFile(path.join(root, 'kept.js'), 'module.exports = 2;\nsomeone else\n', 'utf8');
    await executor.execute(edit('mine.js', 'mine base', 'mine one'), contextFor(root, 'conv-a', 'run-b'));
    const result = await executor.execute(commit('after a failed call'), a);
    expect(result.content).toMatch(/kept\.js/);
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
  });
});

// Reads, waits and approvals never take a line the person wrote. Each case fails on 4509ee35 (except the controls).
describe('what the person writes is not taken by reads, waits or approvals', () => {
  const read = (file: string): ToolCall => ({ id: 'r', name: 'read_file', input: { path: file } });
  const list = (): ToolCall => ({ id: 'l', name: 'list_files', input: {} });
  const question = (): ToolCall => ({ id: 'q', name: 'ask_clarifying_questions', input: { questions: [{ question: 'Which version?', rationale: 'The change depends on it.', options: [{ label: 'One', description: 'Keep one' }, { label: 'Two', description: 'Keep two' }] }] } });
  const headText = (file: string) => git(root, 'show', `HEAD:${file}`);
  const person = (file: string) => appendFile(path.join(root, file), '// PERSON\n', 'utf8');

  it('L: a read of the file before the commit does not take the person\'s line', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await person('kept.js');
    await executor.execute(read('kept.js'), a);
    const result = await executor.execute(commit('after a read'), a);
    process.stdout.write('\nRESULT L ' + JSON.stringify(result.content) + '\n');
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
    expect(result.content).toMatch(/kept\.js/);
  });

  it('M: a listing before the commit does not take the person\'s line', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await person('kept.js');
    await executor.execute(list(), a);
    const result = await executor.execute(commit('after a listing'), a);
    process.stdout.write('\nRESULT M ' + JSON.stringify(result.content) + '\n');
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
    expect(result.content).toMatch(/kept\.js/);
  });

  it('N: the person writes while a read is running', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    const reading = executor.execute(read('kept.js'), a);
    await person('kept.js');
    await reading;
    const result = await executor.execute(commit('during a read'), a);
    process.stdout.write('\nRESULT N ' + JSON.stringify(result.content) + '\n');
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
    expect(result.content).toMatch(/kept\.js/);
  });

  it('O (control): a command that only reads the status leaves the line out and names it', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await person('kept.js');
    await executor.execute(run('git status'), a);
    const result = await executor.execute(commit('after status'), a);
    process.stdout.write('\nRESULT O ' + JSON.stringify(result.content) + '\n');
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
    expect(result.content).toMatch(/kept\.js/);
  });

  it('P: the conversation reads the file, then edits it again, after the person wrote a line', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await person('kept.js');
    await executor.execute(read('kept.js'), a);
    await executor.execute(edit('kept.js', 'module.exports = 2;', 'module.exports = 3;'), a);
    const result = await executor.execute(commit('read then edit'), a);
    process.stdout.write('\nRESULT P ' + JSON.stringify(result.content) + '\n');
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
    expect(result.content).toMatch(/kept\.js/);
  });

  it('Q: the person edits the file while a question is open, then the question is answered and the change committed', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await executor.execute(question(), a);
    await person('kept.js');
    const result = await executor.execute(commit('after the answer'), a);
    process.stdout.write('\nRESULT Q ' + JSON.stringify(result.content) + '\n');
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
    expect(result.content).toMatch(/kept\.js/);
  });

  it('R: a helper touches other files; the person edits kept.js while no helper call runs; the main commit leaves kept.js out', async () => {
    const executor = new ToolExecutor();
    const main = contextFor(root, 'conv-a', 'run-main');
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), main);
    const helper = contextFor(root, 'conv-a', 'run-helper', { isSubagent: true } as Partial<CodeAgentContext>);
    await executor.execute(edit('mine.js', 'mine base', 'mine one'), helper);
    await executor.execute(read('mine.js'), helper);
    await person('kept.js');
    await executor.execute(list(), helper);
    const result = await executor.execute(commit('helper and person'), main);
    process.stdout.write('\nRESULT R ' + JSON.stringify(result.content) + '\n');
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
    expect(headText('mine.js')).toBe('mine one\n');
    expect(result.content).toMatch(/kept\.js/);
  });

  it('S: a command waits for approval; the person edits kept.js meanwhile; once approved, the command runs and kept.js is left out', async () => {
    const { listEveryParkedToolCall, resolveApproval } = await import('../pendingToolApproval');
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    const waiting = contextFor(root, 'conv-a', 'run-a', { autonomy: 'approval_required' } as Partial<CodeAgentContext>);
    const command = executor.execute(run("echo 'other' > other.txt"), waiting);
    for (let i = 0; i < 200 && !listEveryParkedToolCall().some((parked) => parked.toolCallId === 'cmd'); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    await person('kept.js');
    resolveApproval('cmd', 'approved');
    await command;
    const result = await executor.execute(commit('after approval'), a);
    process.stdout.write('\nRESULT S ' + JSON.stringify(result.content) + '\n');
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
    expect(result.content).toMatch(/kept\.js/);
  });

  it('T: a read, a listing and a question, with nobody touching the files: the edit is committed, nothing is left out', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await executor.execute(read('kept.js'), a);
    await executor.execute(list(), a);
    await executor.execute(question(), a);
    const result = await executor.execute(commit('nobody touched it'), a);
    process.stdout.write('\nRESULT T ' + JSON.stringify(result.content) + '\n');
    expect(result.isError).toBeFalsy();
    expect(result.content).not.toMatch(/Left out/);
    expect(headText('kept.js')).toBe('module.exports = 2;\n');
  });

  it('U: the person commits the file themself, then the conversation edits it again: that edit is the conversation\'s own', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await person('kept.js');
    git(root, 'commit', '-qam', 'the person commits');
    await executor.execute(edit('kept.js', 'module.exports = 2;', 'module.exports = 3;'), a);
    const result = await executor.execute(commit('the next edit'), a);
    expect(result.isError).toBeFalsy();
    expect(result.content).not.toMatch(/Left out/);
    expect(headText('kept.js')).toContain('module.exports = 3;');
  });

  it('V: a file marked as changed from outside is the conversation\'s again once the person has committed it', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    await person('kept.js');
    await executor.execute(run("echo 'other' > other.txt"), a);
    git(root, 'commit', '-qam', 'the person commits');
    await executor.execute(edit('kept.js', 'module.exports = 2;', 'module.exports = 3;'), a);
    const result = await executor.execute(commit('the next edit'), a);
    expect(headText('kept.js')).toContain('module.exports = 3;');
    expect(result.content).not.toMatch(/kept\.js \(/);
  });

  it('W: the person edits a file while a long test run goes on: their line is left out and named', async () => {
    const a = contextFor(root, 'conv-a', 'run-a');
    const executor = new ToolExecutor();
    await writeFile(path.join(root, 'slow.test.mjs'), "import test from 'node:test';\ntest('slow', () => new Promise((resolve) => setTimeout(resolve, 1500)));\n");
    git(root, 'add', 'slow.test.mjs');
    git(root, 'commit', '-qm', 'slow test');
    await executor.execute(edit('kept.js', 'module.exports = 1;', 'module.exports = 2;'), a);
    const tests = executor.execute(run('node --test slow.test.mjs'), a);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await person('kept.js');
    await tests;
    const result = await executor.execute(commit('after the tests'), a);
    expect(headText('kept.js')).toBe('module.exports = 1;\n');
    expect(result.content).toMatch(/kept\.js \(it changed/);
  });
});
