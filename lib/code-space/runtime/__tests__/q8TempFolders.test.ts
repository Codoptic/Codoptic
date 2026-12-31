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

// Q8 (31 Dec 2026). Owner decision: writes in /tmp, /private/tmp and the folder in $TMPDIR no longer ask. Everything else stays as strict
// as before. Each row says what must happen. The file tools are checked alongside the command path.

const tag = `${process.pid}-${Date.now()}`;
const project = path.join(process.cwd(), `.tmp-q8-project-${tag}`);
const runFolder = mkdtempSync(path.join(os.tmpdir(), 'q8-run-'));
const tmpLink = `/tmp/q8-home-link-${tag}`;
const runLink = path.join(runFolder, 'home-link');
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
    ['.. out of $TMPDIR, past its parent', 'echo hi > $TMPDIR/../../escape.txt'],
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
