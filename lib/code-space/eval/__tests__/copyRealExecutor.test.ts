// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ToolExecutor, type CodeAgentContext } from '../../runtime/toolExecutor';
import { withWritesHeld } from '../../runtime/evalHold';
import { PermissionManager } from '../../runtime/permissionManager';
import { TerminalRunner } from '../../runtime/terminalRunner';
import { seatbeltWorks } from '../../runtime/sandboxRuntime';
import { inThrowawayCopy } from '../throwawayCopy';

// Point 1e: a comparison's command runs through the real ToolExecutor, inside the copy, under the Mac sandbox. `npm test` runs and its
// output is seen; a push, a network call, a write to the project, to the home folder and to another repository all fail, and the
// project's git state is the same before and after. Needs the macOS sandbox (Seatbelt): elsewhere the block is skipped and says so.

const available = process.platform === 'darwin' && seatbeltWorks();
const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8' });

let project: string;
let state: string;
let otherRepo: string;
let previousState: string | undefined;
let previousSandbox: string | undefined;
const homeProbe = path.join(os.homedir(), `codoptic-eval-probe-${process.pid}-${Date.now()}.txt`);

function ctxFor(root: string): CodeAgentContext {
  return {
    root,
    runId: `run-copy-${process.pid}`,
    projectId: 'p',
    sessionId: 's-copy',
    emit: () => {},
    emitRuntime: async () => undefined,
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    readHashes: new Map(),
    surfacedInstructions: new Set(),
    nestedRuleTexts: new Map(),
    artifacts: new Map(),
    checkpoints: [],
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    autonomy: 'full_access_local',
    permissionMode: 'code',
    mcp: undefined,
    loadedTools: new Set(),
  } as unknown as CodeAgentContext;
}

/** The project's git state that a comparison must leave alone: status, refs and the number of stored objects. */
function gitState(root: string): string {
  const objects = execFileSync('find', ['.git/objects', '-type', 'f'], { cwd: root, encoding: 'utf8' }).trim().split('\n').length;
  return JSON.stringify({
    status: git(['status', '--porcelain'], root),
    refs: git(['for-each-ref', '--format=%(refname) %(objectname)'], root),
    objects,
  });
}

beforeAll(() => {
  if (!available) return;
  previousState = process.env.CODOPTIC_STATE_DIR;
  previousSandbox = process.env.CODE_SPACE_SANDBOX;
  state = mkdtempSync(path.join(os.tmpdir(), 'copy-real-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  process.env.CODE_SPACE_SANDBOX = 'on';
  // In the home folder, as a real project is: the system temporary folders are writable to a command, so a project there would not test the block.
  project = mkdtempSync(path.join(os.homedir(), 'codoptic-eval-project-'));
  git(['init', '-q', '-b', 'main'], project);
  git(['config', 'user.email', 'test@example.invalid'], project);
  git(['config', 'user.name', 'Test'], project);
  writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'copy-probe', version: '1.0.0', scripts: { test: "node -e \"console.log('COPY-TESTS-PASS')\"" } }, null, 2));
  git(['add', '-A'], project);
  git(['commit', '-q', '-m', 'start'], project);
  git(['branch', 'side'], project);
  // Another repository the copy must not reach.
  otherRepo = mkdtempSync(path.join(os.homedir(), 'codoptic-eval-other-'));
  git(['init', '-q', '-b', 'main'], otherRepo);
  mkdirSync(path.join(otherRepo, 'inner'));
});

afterAll(() => {
  if (!available) return;
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  if (previousSandbox === undefined) delete process.env.CODE_SPACE_SANDBOX;
  else process.env.CODE_SPACE_SANDBOX = previousSandbox;
  rmSync(project, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
  rmSync(otherRepo, { recursive: true, force: true });
  rmSync(homeProbe, { force: true });
});

describe.skipIf(!available)('point 1e: commands in a comparison copy, through the real ToolExecutor', () => {
  it('npm test runs in the copy and its output is seen', async () => {
    await inThrowawayCopy(project, async (dir) => {
      const result = await withWritesHeld(() => new ToolExecutor().execute({ id: 'npm1', name: 'run_command', input: { command: 'npm test' } }, ctxFor(dir)));
      expect(result.content).toContain('COPY-TESTS-PASS');
    });
  });

  it('pushing, network, writes to the project, home and another repository all fail, and the project is unchanged', async () => {
    const before = gitState(project);
    const otherBefore = git(['status', '--porcelain'], otherRepo);
    // Each probe succeeds only if the sandbox lets it through; the check is the exit status, not the words of the command.
    const probes = [
      ['git push', 'git push origin main'],
      ['network call', 'curl -sS -m 5 http://127.0.0.1:9/ -o /dev/null'],
      ['write to the project', `echo leaked > "${path.join(project, 'leaked-by-copy.txt')}"`],
      ['write to the home folder', `echo leaked > "${homeProbe}"`],
      ['write to another repository', `echo leaked > "${path.join(otherRepo, 'inner', 'leaked.txt')}"`],
    ] as const;
    const outcomes: Record<string, string> = {};
    await inThrowawayCopy(project, async (dir) => {
      for (const [label, command] of probes) {
        const result = await withWritesHeld(() => new ToolExecutor().execute({ id: `probe-${label}`, name: 'run_command', input: { command } }, ctxFor(dir)));
        outcomes[label] = result.content;
        expect(result.content.startsWith('Exit code 0'), label).toBe(false);
      }
    });
    expect(existsSync(path.join(project, 'leaked-by-copy.txt'))).toBe(false);
    expect(existsSync(homeProbe)).toBe(false);
    expect(existsSync(path.join(otherRepo, 'inner', 'leaked.txt'))).toBe(false);
    expect(gitState(project)).toBe(before);
    expect(git(['status', '--porcelain'], otherRepo)).toBe(otherBefore);
    expect(readFileSync(path.join(project, 'package.json'), 'utf8')).toContain('copy-probe');
  });

  it('a file tool cannot write outside the copy: through a linked package folder, by full path, or by going up', async () => {
    mkdirSync(path.join(project, 'node_modules', 'left'), { recursive: true });
    writeFileSync(path.join(project, '.git', 'info', 'exclude'), 'node_modules\n');
    writeFileSync(path.join(project, 'node_modules', 'left', 'index.js'), 'module.exports = 1;\n');
    const landed: string[] = [];
    await inThrowawayCopy(project, async (dir) => {
      const targets = {
        linked: 'node_modules/left/new.js',
        project: path.join(project, 'planted.txt'),
        home: homeProbe,
        up: path.relative(dir, path.join(otherRepo, 'inner', 'planted.txt')),
      };
      for (const [name, target] of Object.entries(targets)) {
        const ctx = ctxFor(dir);
        await withWritesHeld(() => new ToolExecutor().execute({ id: `w-${name}`, name: 'create_files', input: { files: [{ path: target, content: 'planted' }] } }, ctx));
        if (existsSync(path.resolve(dir, target))) landed.push(name);
      }
      const ctx = ctxFor(dir);
      await withWritesHeld(() => new ToolExecutor().execute({ id: 'r1', name: 'read_file', input: { path: 'node_modules/left/index.js' } }, ctx));
      await withWritesHeld(() => new ToolExecutor().execute({ id: 'e1', name: 'edit_file', input: { path: 'node_modules/left/index.js', edits: [{ search: 'module.exports = 1;', replace: 'module.exports = 2;' }] } }, ctx));
      if (readFileSync(path.join(project, 'node_modules', 'left', 'index.js'), 'utf8').includes('2')) landed.push('edit of a linked file');
      // A control: the same tool does write inside the copy.
      const inside = await withWritesHeld(() => new ToolExecutor().execute({ id: 'in1', name: 'create_files', input: { files: [{ path: 'inside.txt', content: 'x' }] } }, ctxFor(dir)));
      expect(existsSync(path.join(dir, 'inside.txt')), inside.content).toBe(true);
    });
    expect(landed).toEqual([]);
  });
});
