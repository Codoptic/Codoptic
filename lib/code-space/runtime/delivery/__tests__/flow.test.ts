import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { advanceIssueRun, openIssuePullRequest, type DeliveryDeps, type PublishInput } from '../runIssue';
import { checksFromEvents } from '../production';
import { listLedger, updateLedger, type LedgerEntry } from '../ledger';
import { PROOF_START } from '../proof';

let stateDir: string;
let projectRoot: string;
beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'deliv-flow-state-'));
  projectRoot = await mkdtemp(path.join(os.tmpdir(), 'deliv-flow-project-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await Promise.all([stateDir, projectRoot].map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Fake effects. Every outside call is recorded, so tests can see what was asked. */
function deps(now: { t: number }, log: { published: PublishInput[]; pushes: number; edits: string[]; tells: string[] }, over: Partial<DeliveryDeps> = {}): DeliveryDeps {
  return {
    now: () => now.t,
    copy: async () => ({ ok: true, path: projectRoot, branch: 'codoptic/run-x', base: 'base' }),
    startAgent: async () => ({ ok: true, runId: 'run-1' }),
    runStatus: async () => null,
    evidence: async () => ({ checks: [{ command: 'npm test', result: 'passed' }], screenshots: [], visibility: 'PRIVATE' }),
    publish: async (input) => {
      log.published.push(input);
      return { ok: true, url: 'https://github.com/acme/app/pull/12' };
    },
    pushPictures: async () => {
      log.pushes += 1;
      return { ok: true, urls: ['https://github.com/acme/app/blob/codoptic-proof/pr-12/a.png?raw=true'] };
    },
    editBody: async (_cwd, _url, body) => {
      log.edits.push(body);
      return { ok: true };
    },
    watchPullRequest: async () => undefined,
    tell: async (_runId, text) => {
      log.tells.push(text);
    },
    changedFiles: async () => ['src/a.ts'],
    ...over,
  };
}

const emptyLog = () => ({ published: [] as PublishInput[], pushes: 0, edits: [] as string[], tells: [] as string[] });

const working = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({ key: 'repair#test@M1', issue: 5, title: 'Repair main: test', url: 'u', state: 'working', kind: 'repair', reason: '', startedAt: 1, updatedAt: 1, runId: 'run-1', copyPath: projectRoot, branch: 'codoptic/run-x', baseSha: 'base', brokenFirstBad: 'M1', brokenCheck: 'test', culpritOurs: true, ...over });

describe('fault 5: a repair finishes like an issue run', () => {
  it('a finished repair with a change becomes ready and the yes opens a pull request that says what it repairs', async () => {
    const now = { t: 10 };
    const log = emptyLog();
    await updateLedger(projectRoot, 'repair#test@M1', () => working());
    const entry = (await listLedger(projectRoot))[0]!;
    const env = deps(now, log, { runStatus: async () => ({ ended: true, state: 'done', filesChanged: 1 }) });
    const ready = await advanceIssueRun(projectRoot, 'app', entry, false, env);
    expect(ready.state).toBe('ready');
    expect(log.tells[0]).toContain('The fix for main is ready');
    const opened = await openIssuePullRequest(projectRoot, 'app', ready, false, env);
    expect(opened.state).toBe('pr_open');
    expect(log.published[0]!.body).toContain('Repairs main: test broke at M1');
    expect(log.published[0]!.body).toContain(PROOF_START);
  });

  it('a repair that finishes with nothing changed says why, as failed', async () => {
    const now = { t: 10 };
    const log = emptyLog();
    await updateLedger(projectRoot, 'repair#test@M1', () => working());
    const entry = (await listLedger(projectRoot))[0]!;
    const next = await advanceIssueRun(projectRoot, 'app', entry, false, deps(now, log, { runStatus: async () => ({ ended: true, state: 'done', filesChanged: 0 }) }));
    expect(next).toMatchObject({ state: 'failed' });
    expect(next.reason).toContain('without changing any file');
  });
});

describe('fault 10: an interrupted run moves on when its run finishes', () => {
  it('an interrupted entry whose run later finishes becomes ready', async () => {
    const now = { t: 10 };
    const log = emptyLog();
    await updateLedger(projectRoot, 'repair#test@M1', () => working({ state: 'interrupted', reason: 'stopped' }));
    const entry = (await listLedger(projectRoot))[0]!;
    const next = await advanceIssueRun(projectRoot, 'app', entry, false, deps(now, log, { runStatus: async () => ({ ended: true, state: 'done', filesChanged: 2 }) }));
    expect(next.state).toBe('ready');
  });

  it('an interrupted entry whose run is running again goes back to working', async () => {
    const now = { t: 10 };
    await updateLedger(projectRoot, 'repair#test@M1', () => working({ state: 'interrupted' }));
    const entry = (await listLedger(projectRoot))[0]!;
    const next = await advanceIssueRun(projectRoot, 'app', entry, false, deps(now, emptyLog(), { runStatus: async () => ({ ended: false, state: 'working' }) }));
    expect(next.state).toBe('working');
  });
});

describe('fault 9: pictures in the description', () => {
  const shots = { checks: [{ command: 'npm test', result: 'passed' as const }], screenshots: ['/tmp/x/home.png'] };

  it('a private repository: the pictures are pushed, the description is updated with them, and the pull request opens', async () => {
    const now = { t: 10 };
    const log = emptyLog();
    const entry = working({ kind: 'issue', key: 'issue#5:2', title: 'Add search', state: 'ready', runId: 'run-1' });
    const next = await openIssuePullRequest(projectRoot, 'app', entry, false, deps(now, log, { evidence: async () => ({ ...shots, visibility: 'PRIVATE' }) }));
    expect(next.state).toBe('pr_open');
    expect(log.pushes).toBe(1);
    expect(log.edits[0]).toContain('![screenshot 1](https://github.com/acme/app/blob/codoptic-proof/pr-12/a.png?raw=true)');
  });

  it('a public repository: pictures are withheld and never pushed unless the setting is on', async () => {
    const now = { t: 10 };
    const log = emptyLog();
    const entry = working({ kind: 'issue', key: 'issue#5:2', title: 'Add search', state: 'ready', runId: 'run-1' });
    await openIssuePullRequest(projectRoot, 'app', entry, false, deps(now, log, { evidence: async () => ({ ...shots, visibility: 'PUBLIC' }) }));
    expect(log.pushes).toBe(0);
    expect(log.edits[0]).toContain('withheld');
    const on = emptyLog();
    await openIssuePullRequest(projectRoot, 'app', entry, false, deps(now, on, { evidence: async () => ({ ...shots, visibility: 'PUBLIC' }) }), true);
    expect(on.pushes).toBe(1);
  });

  it('a failed push still opens the pull request, and says so', async () => {
    const now = { t: 10 };
    const log = emptyLog();
    const entry = working({ kind: 'issue', key: 'issue#5:2', title: 'Add search', state: 'ready', runId: 'run-1' });
    const next = await openIssuePullRequest(projectRoot, 'app', entry, false, deps(now, log, { evidence: async () => ({ ...shots, visibility: 'PRIVATE' }), pushPictures: async () => ({ ok: false, why: 'the push was refused' }) }));
    expect(next.state).toBe('pr_open');
    expect(next.reason).toContain('could not be pushed: the push was refused');
  });
});

describe('fault 7: check results come from the recorded tool results', () => {
  // The writer (codeAgentLoop.ts, the emitRuntime call after a tool result) records a validation command as tool.completed with the
  // payload { tool, recoverable, command, error }: `error` is present only when the command failed. Failed validation commands
  // are recoverable, so they are never tool.failed. These events use that shape.
  const ran = (command: string, failed: boolean) => ({ type: 'tool.completed', payload: { tool: 'run_command', recoverable: true, command, ...(failed ? { error: 'Exit code 1' } : {}) } });
  const edit = { type: 'tool.completed', payload: { tool: 'edit_file', recoverable: undefined, command: undefined } };

  it('a failed validation command is shown as failed, not passed', () => {
    expect(checksFromEvents([ran('npm test', true)])).toEqual([{ command: 'npm test', result: 'failed' }]);
  });

  it('a test that passed before the last edit is ran before the last change, never passed', () => {
    expect(checksFromEvents([ran('npm test', false), edit])).toEqual([{ command: 'npm test', result: 'ran_before_last_change' }]);
  });

  it('a shell command that may change files counts as a change: sed -i and npm install make a passing check ran before the last change', () => {
    for (const command of ['sed -i s/a/b/ app.txt', 'npm install', 'echo x > app.txt', 'npx prettier --write src', 'ls | sh', 'npx eslint --fix src', 'npx vitest run -u']) {
      const checks = checksFromEvents([ran('npm test', false), ran(command, false)]);
      expect(checks).toContainEqual({ command: 'npm test', result: 'ran_before_last_change' });
      expect(checks.some((check) => check.result === 'passed')).toBe(false);
    }
  });

  it('a read-only shell command or a check does not count as a change: git status, ls and a test run keep a passing check passed', () => {
    for (const command of ['git status', 'ls', 'ls -la src && cat app.txt', 'grep -n test app.txt', 'npm test']) {
      expect(checksFromEvents([ran('npm test', false), ran(command, false)])).toEqual([{ command: 'npm test', result: 'passed' }]);
    }
  });

  it('a test run after the last edit is passed; the latest result of a command counts', () => {
    expect(checksFromEvents([ran('npm test', true), edit, ran('npm test', false)])).toEqual([{ command: 'npm test', result: 'passed' }]);
  });
});

describe('redaction: nothing secret, and no local path, reaches GitHub', () => {
  it('the title, the body and the edited description have secrets and local paths removed', async () => {
    const now = { t: 9_000 };
    const log = emptyLog();
    const secret = 'ghp_' + 'a'.repeat(36);
    const entry = working({ kind: 'issue', key: 'issue#5:2', title: `Add search ${secret}`, state: 'ready', runId: 'run-1' });
    const edits: string[] = [];
    const next = await openIssuePullRequest(
      projectRoot,
      'app',
      entry,
      false,
      deps(now, log, {
        evidence: async () => ({ checks: [{ command: `npm test -- --token=${secret}`, result: 'passed' as const }], screenshots: ['/Users/someone/private/home.png'], visibility: 'PRIVATE' }),
        pushPictures: async () => ({ ok: false, why: `the push was refused in /Users/someone/Downloads/secret-copy with ${secret}` }),
        editBody: async (_copy, _url, body) => {
          edits.push(body);
          return { ok: true };
        },
      }),
    );
    expect(next.state).toBe('pr_open');
    const sent = log.published[0]!;
    expect(sent.title).not.toContain(secret);
    expect(sent.body).not.toContain(secret);
    const everything = [sent.title, sent.body, ...edits].join('\n');
    expect(everything).not.toContain(secret);
    expect(everything).not.toContain('/Users/someone');
    expect(everything).toContain('[REDACTED]');
  });
});

