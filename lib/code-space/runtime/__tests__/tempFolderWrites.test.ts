import { mkdirSync, mkdtempSync, rmSync, symlinkSync, existsSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { decideShellCommand } from '../shell/policy';
import { locateToolFile } from '../repoMap';
import { runTempDir } from '../runTempDir';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// Owner decision: writes in /tmp, /private/tmp and the folder in $TMPDIR no longer ask. Everything else stays as strict
// as before. Each row says what must happen. The file tools are checked alongside the command path.

const tag = `${process.pid}-${Date.now()}`;
const project = path.join(process.cwd(), `.tmp-q8-project-${tag}`);
const runFolder = mkdtempSync(path.join(os.tmpdir(), 'q8-run-'));
const tmpLink = `/tmp/q8-home-link-${tag}`;
const runLink = path.join(runFolder, 'home-link');
/** Out of every temporary folder, however deep this machine keeps them: two levels up is still /tmp on Linux. */
const UP = Array.from({ length: runFolder.split('/').length }, () => '..').join('/');
const exec = `q8-exec-${tag}`;
const execRunId = `q8-exec-run-${tag}`;

beforeAll(() => {
  mkdirSync(project, { recursive: true });
  symlinkSync(os.homedir(), tmpLink);
  symlinkSync(os.homedir(), runLink);
});
afterAll(() => {
  // A link is removed as a link, never followed into the home folder.
  for (const link of [tmpLink, runLink]) try { unlinkSync(link); } catch { /* not made */ }
  for (const folder of [project, runFolder, runTempDir(execRunId), `/tmp/${exec}`]) rmSync(folder, { recursive: true, force: true });
});

const verdict = (line: string, tempDir?: string) => decideShellCommand(line, { root: project, cwd: project, ...(tempDir ? { tempDir } : {}) }).verdict;

// Two rounds of a real improve loop stood still on a `cd` to a temporary folder (2 Jan 2027): writing there was free, going there asked.
describe('temporary folders: going there', () => {
  for (const line of [
    'cd "$TMPDIR" && mkdir -p try/src && cat > try/src/a.js <<\'EOF\'\nexport const a = 1;\nEOF',
    'cd $TMPDIR && ls',
    'cd ${TMPDIR}/sub && echo hi > out.txt',
    'cd /tmp && ls -la',
    'cd /private/tmp/q8-check && cat a.txt && echo hi > b.txt',
    'cd /tmp/q8-check && node a.js',
  ]) it(`does not ask: ${line.slice(0, 60)}`, () => expect(verdict(line, runFolder), line).toBe('allow'));

  for (const [what, line] of [
    ['a link in /tmp that points at the home folder', `cd ${tmpLink} && echo hi > out.txt`],
    ['only reading through that link', `cd ${tmpLink} && ls`],
    ['.. out of the run folder', `cd $TMPDIR/${UP} && echo hi > out.txt`],
    ['going on to the home folder', `cd /tmp && cd ${os.homedir()} && ls`],
    ['a write up and out of the folder', 'cd /tmp/q8-check && echo hi > ../../Users/q8/out.txt'],
    ['a git hook, when the cd fails', 'cd /tmp/q8-missing; echo x > .git/hooks/pre-commit'],
    ['a git hook, after a subshell', '(cd /tmp/q8-check); echo x > .git/hooks/pre-commit'],
    ['a git hook, when the cd works in a pipe', 'cd /tmp/q8-check | echo x > .git/hooks/pre-commit'],
    ['an instruction file, when the cd fails', 'cd /tmp/q8-missing || echo x > AGENTS.md'],
    ['$TMPDIR set by the command itself', 'export TMPDIR=$HOME; cd $TMPDIR && ls'],
    ['a pattern', 'cd /tmp/q8* && ls'],
    ['deleting everything there', 'cd /tmp && rm -rf *'],
    ['deleting the run folder from inside', 'cd $TMPDIR && rm -rf ../*'],
    ['an install', 'cd /tmp/q8-check && npm publish'],
    ['another folder', 'cd /Users/q8/other && ls'],
    ['going up again, which leaves the project if the first cd failed', 'cd $TMPDIR/sub && cd .. && echo hi > out.txt'],
  ] as Array<[string, string]>) it(`still asks: ${what}`, () => expect(verdict(line, runFolder), line).not.toBe('allow'));

  it('asks as before where there is no run folder', () => expect(verdict('cd /tmp && ls')).toBe('ask'));
});

describe('temporary folders: the command path (run temp folder set)', () => {
  const allowed = [
    'mkdir -p /tmp/q8-check/a/b',
    'echo hi > /tmp/q8-check.txt',
    'cp README.md /private/tmp/q8-copy.txt',
    'mkdir -p "$TMPDIR/sub/deeper"',
    'echo hi > ${TMPDIR}/out.txt',
    'echo hi > $TMPDIR/inner/../out.txt',
    'echo hi > /dev/null',
  ];
  for (const line of allowed) it(`does not ask: ${line}`, () => expect(verdict(line, runFolder), line).toBe('allow'));

  const asked: Array<[string, string]> = [
    ['a link in /tmp that points at the home folder', `echo hi > ${tmpLink}/out.txt`],
    ['a link in the run folder that points at the home folder', `echo hi > $TMPDIR/home-link/out.txt`],
    ['.. out of /tmp to the home folder', 'echo hi > /tmp/../Users/q8/out.txt'],
    ['.. out of $TMPDIR, past its parent', `echo hi > $TMPDIR/${UP}/escape.txt`],
    ['the run folder itself, deleted', 'rm -rf $TMPDIR'],
    ['the run folder, braces, deleted', 'rm -rf ${TMPDIR}/'],
    ['$TMPDIR set by the command itself to the home folder', 'export TMPDIR=$HOME; echo hi > $TMPDIR/out.txt'],
    ['$TMPDIR set for one command to the home folder', 'TMPDIR=/Users/q8 touch $TMPDIR/out.txt'],
    ['$TMPDIR set by sourcing a file', 'source ./env.sh && echo hi > $TMPDIR/out.txt'],
    ['another folder under /var/folders', 'echo hi > /var/folders/zz/abc/T/someone-elses.txt'],
    ['a /tmp write mixed with a write to the home folder', 'echo hi > /tmp/a.txt; echo hi > ~/q8.txt'],
    ['a /tmp write mixed with a write outside the project', 'cp x.txt /tmp/a.txt && echo y > ../outside.txt'],
    ['a path built from the home variable', 'echo hi > $HOME/out.txt'],
    ['a path that walks out of /private/tmp', 'tee /private/tmp/q8/../../../Users/q8 < /dev/null'],
  ];
  for (const [why, line] of asked) it(`asks (${why}): ${line}`, () => expect(verdict(line, runFolder), line).toBe('ask'));

  // Deleting /tmp, /private/tmp or every file in them is refused outright by the destructive-command breaker, which predates
  // this change and is stricter than asking. Those rows only need to be not allowed.
  const notAllowed = ['rm -rf /tmp', 'rm -rf /private/tmp', 'rm -rf /tmp/*', 'rm -rf /tmp/q8-*'];
  for (const line of notAllowed) it(`does not run without a yes (deleting /tmp itself or a wide pattern in it): ${line}`, () => expect(verdict(line, runFolder), line).not.toBe('allow'));
});

describe('temporary folders: the command path, no run folder (the terminal pane)', () => {
  it('writes in /tmp without asking, and asks through a link out of /tmp', () => {
    expect(verdict('echo x > /tmp/scratch.txt')).toBe('allow');
    expect(verdict(`echo x > ${tmpLink}/out.txt`)).toBe('ask');
    expect(verdict('rm -rf /tmp')).not.toBe('allow');
    expect(verdict('rm -rf /tmp/*')).not.toBe('allow');
  });
});

describe('temporary folders: the file tools', () => {
  // The file tools write only inside the project (and folders added with /add-dir). They never ask, so /tmp stays refused for them,
  // and a link out of /tmp or a `..` out of it is refused too.
  const refused = [`/tmp/q8-file-${tag}.txt`, `${tmpLink}/out.txt`, `/tmp/../Users/q8/out.txt`, `${runFolder}/out.txt`, '../outside.txt'];
  for (const file of refused) it(`refuses without asking: ${file}`, () => expect(locateToolFile(project, undefined, file)).toBeNull());
  it('still reads and writes inside the project', () => expect(locateToolFile(project, undefined, 'src/a.ts')?.relative).toBe('src/a.ts'));
});

describe('a temporary-folder write runs without a question (the execute path)', () => {
  it('runs mkdir -p in /tmp at once, with no approval card', async () => {
    const asked: string[] = [];
    const ctx = context('auto_safe_tools', execRunId, { emitRuntime: async (type: string) => void asked.push(type) });
    const result = await new ToolExecutor().execute({ id: 'tmp-1', name: 'run_command', input: { command: `mkdir -p /tmp/${exec}/a/b` } }, ctx);
    expect(result.isError, result.content).toBeFalsy();
    expect(asked).not.toContain('tool.approval.required');
    expect(existsSync(`/tmp/${exec}/a/b`)).toBe(true);
  }, 30_000);
});


function context(autonomy: CodeAgentContext['autonomy'], runId: string, overrides: Partial<CodeAgentContext> = {}, approvalTimeoutMs?: number): CodeAgentContext {
  return {
    root: project,
    runId,
    projectId: 'proj',
    sessionId: 'sess',
    autonomy,
    emit: (_event: AgentSSEEvent) => undefined,
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    ...(approvalTimeoutMs ? { approvalTimeoutMs } : {}),
    ...overrides,
  } as CodeAgentContext;
}
