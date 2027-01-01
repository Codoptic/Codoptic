import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ciGapMs, isNamedAddress, readAddress, readChecks, summariseChecks, type WatchLook } from '../wakes/ciWatch';
import { armWake, cancelWake, type WakeDeps } from '../wakes/dispatcher';
import { listWakes, loadWake, saveWake, wakeView, type Wake } from '../wakes/store';
import { waitFor } from '../tools/waitTool';
import type { CodeAgentContext } from '../tools/context';

const SHA = '0123456789abcdef0123456789abcdef01234567';

let dir: string;
let root: string;
let fakeBin: string;
let log: string;
const savedPath = process.env.PATH;
const savedState = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-w7-'));
  root = path.join(dir, 'project');
  fakeBin = path.join(dir, 'bin');
  log = path.join(dir, 'gh.log');
  await mkdir(root);
  await mkdir(fakeBin);
  await writeFile(path.join(root, 'README.md'), '# project\n\nLive at http://127.0.0.1:9/ when it is up.\n');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
});

afterEach(async () => {
  for (const wake of await listWakes()) await cancelWake(wake.sessionId);
  process.env.PATH = savedPath;
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** A fake `gh` program on the PATH. It logs its arguments and prints the JSON written for its first argument group. */
async function fakeGh(replies: Record<string, { stdout?: string; stderr?: string; code?: number }>): Promise<void> {
  const cases = Object.entries(replies).map(([key, reply]) => `case "$*" in *"${key}"*) printf '%s' '${(reply.stdout ?? '').replace(/'/g, "'\\''")}'; printf '%s' '${(reply.stderr ?? '').replace(/'/g, "'\\''")}' >&2; exit ${reply.code ?? 0};; esac`).join('\n');
  const script = `#!/bin/sh\necho "$*" >> "${log}"\n${cases}\necho "no fake reply for $*" >&2\nexit 1\n`;
  await writeFile(path.join(fakeBin, 'gh'), script);
  await chmod(path.join(fakeBin, 'gh'), 0o755);
  process.env.PATH = `${fakeBin}:${savedPath}`;
}

const runsJson = (runs: Array<{ name: string; status: string; conclusion: string | null }>) =>
  JSON.stringify({ total_count: runs.length, check_runs: runs.map((run) => ({ ...run, html_url: `https://example.invalid/checks/${run.name}` })) });
const statusJson = (state: string) => JSON.stringify({ state, statuses: [], total_count: 0 });

describe('summariseChecks (ordinary cases and the failing ones)', () => {
  const run = (status: string, conclusion: string | null = null) => ({ name: 'unit', status, conclusion, url: 'u' });
  const table: Array<[string, Parameters<typeof summariseChecks>, string]> = [
    ['no checks at all', [[], []], 'no_checks'],
    ['every check passed', [[run('completed', 'success'), run('completed', 'neutral'), run('completed', 'skipped')], []], 'passed'],
    ['one still running', [[run('completed', 'success'), run('in_progress')], []], 'pending'],
    ['one failed while another runs: failed now', [[run('completed', 'failure'), run('in_progress')], []], 'failed'],
    ['a timed out check is a failure', [[run('completed', 'timed_out')], []], 'failed'],
    ['a legacy status that failed', [[run('completed', 'success')], [{ context: 'ci/deploy', state: 'failure', url: 'u' }]], 'failed'],
    ['a legacy status still pending', [[], [{ context: 'ci/deploy', state: 'pending', url: 'u' }]], 'pending'],
    ['a legacy status passed', [[], [{ context: 'ci/deploy', state: 'success', url: 'u' }]], 'passed'],
  ];
  it.each(table)('%s', (_name, [runs, statuses], outcome) => {
    expect(summariseChecks(runs, statuses).outcome).toBe(outcome);
  });
});

describe('ciGapMs', () => {
  it('starts at 30 seconds, doubles, and stops at 10 minutes', () => {
    expect([0, 1, 2, 3].map(ciGapMs)).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(ciGapMs(20)).toBe(10 * 60_000);
  });
});

describe('isNamedAddress', () => {
  it('accepts an address the project text names, with or without the trailing slash', () => {
    expect(isNamedAddress('https://app.example.com/', ['Live at https://app.example.com'])).toBe(true);
    expect(isNamedAddress('https://app.example.com', ['see https://app.example.com/ now'])).toBe(true);
  });
  it('refuses an address nothing names, and one on another host', () => {
    expect(isNamedAddress('https://evil.example.net/', ['Live at https://app.example.com'])).toBe(false);
    expect(isNamedAddress('https://app.example.com.evil.net', ['Live at https://app.example.com'])).toBe(false);
  });
});

describe('readChecks with the real gh program (a fake on the PATH)', () => {
  it('reads a commit from the repository it runs in, with fixed arguments', async () => {
    await fakeGh({ [`commits/${SHA}/check-runs`]: { stdout: runsJson([{ name: 'unit', status: 'completed', conclusion: 'success' }]) }, [`commits/${SHA}/status`]: { stdout: statusJson('success') } });
    const look = await readChecks(root, SHA);
    expect(look.outcome).toBe('passed');
    const calls = await readFile(log, 'utf8');
    expect(calls).toContain(`api repos/:owner/:repo/commits/${SHA}/check-runs`);
  });

  it('says at once when gh is not signed in, and names the fix', async () => {
    await fakeGh({ 'check-runs': { stderr: 'To get started with GitHub CLI, please run: gh auth login', code: 4 } });
    const look = await readChecks(root, SHA);
    expect(look.outcome).toBe('unavailable');
    expect(look.message).toMatch(/not signed in/);
  });

  it('says at once when gh is not installed', async () => {
    process.env.PATH = path.join(dir, 'nothing-here');
    const look = await readChecks(root, SHA);
    expect(look.outcome).toBe('unavailable');
    expect(look.message).toMatch(/not installed/);
  });

  it('says at once when gh cannot find the pull request, rather than waiting on it silently', async () => {
    await fakeGh({ 'pr view 999': { stderr: 'no pull requests found for branch "x"', code: 1 } });
    const look = await readChecks(root, '999');
    expect(look.outcome).toBe('unavailable');
    expect(look.message).toMatch(/could not read pull request 999/);
  });

  it('reads a pull request through its head commit', async () => {
    await fakeGh({ 'pr view 42': { stdout: JSON.stringify({ headRefOid: SHA }) }, [`commits/${SHA}/check-runs`]: { stdout: runsJson([{ name: 'unit', status: 'in_progress', conclusion: null }]) }, [`commits/${SHA}/status`]: { stdout: statusJson('pending') } });
    const look = await readChecks(root, '42');
    expect(look.outcome).toBe('pending');
  });
});

describe('readAddress against a local test server', () => {
  let server: http.Server;
  let url: string;
  let version = '2.3.0';
  beforeEach(async () => {
    // The test page is a browser page (happy-dom), so the server answers the cross-origin read like a real host that allows it.
    server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }); res.end(`running version ${version}`); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('is pending until the page shows the expected text, then passed', async () => {
    expect((await readAddress(url, '2.3.1')).outcome).toBe('pending');
    version = '2.3.1';
    const look = await readAddress(url, '2.3.1');
    expect(look.outcome).toBe('passed');
    expect(look.facts).toContain('2.3.1');
  });
});

describe('waitFor for checks and addresses', () => {
  const ctx = (extra: Partial<CodeAgentContext> = {}) => ({ root, runId: 'run-ci', sessionId: 's-ci', projectId: 'p', ...extra }) as CodeAgentContext;
  const ask = (input: Record<string, unknown>) => waitFor({ id: '1', name: 'wait_for', input }, ctx());

  it('refuses at once, and keeps no wait, when gh is not signed in', async () => {
    await fakeGh({ 'check-runs': { stderr: 'gh auth login', code: 4 } });
    const result = await ask({ reason: 'the build', checks: SHA });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/not signed in/);
    expect(await listWakes()).toEqual([]);
  });

  it('sleeps on pending checks, and the wait shows what it waits for and since when', async () => {
    await fakeGh({ [`commits/${SHA}/check-runs`]: { stdout: runsJson([{ name: 'unit', status: 'in_progress', conclusion: null }]) }, [`commits/${SHA}/status`]: { stdout: statusJson('pending') } });
    const before = Date.now();
    const result = await ask({ reason: 'the build, then deploy', checks: SHA });
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/^Asleep until/);
    const wake = (await listWakes())[0]!;
    expect(wake.ci).toEqual({ ref: SHA });
    const view = wakeView(wake);
    expect(view.ci).toEqual({ ref: SHA });
    expect(view.armedAt).toBeGreaterThanOrEqual(before);
  });

  it('says at once when no checks have started on the commit yet, and that it will say so if none start', async () => {
    await fakeGh({ [`commits/${SHA}/check-runs`]: { stdout: runsJson([]) }, [`commits/${SHA}/status`]: { stdout: statusJson('pending') } });
    const result = await ask({ reason: 'the build', checks: SHA });
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/No checks have started on/);
    expect(result.content).toMatch(/15 minutes/);
    expect(await listWakes()).toHaveLength(1);
  });

  it('refuses an address that nothing in the project or the person names', async () => {
    const result = await ask({ reason: 'the deploy', address: 'https://elsewhere.example.net/', expect: '2.3.1' });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/names/);
  });

  it('refuses a checks value that is neither a commit nor a pull request', async () => {
    const result = await ask({ reason: 'the build', checks: 'main; rm -rf' });
    expect(result.isError).toBe(true);
  });
});

describe('waking on checks and addresses', () => {
  const wakeOf = (extra: Partial<Wake> = {}): Wake => ({ version: 1, sessionId: 's-ci', runId: 'run-ci', projectRoot: root, projectName: 'p', reason: 'the checks', armedAt: Date.now(), dueAt: Date.now() + 24 * 3_600_000, count: 1, quiet: 0, ...extra });

  function deps(looks: WatchLook[]) {
    const woken: string[] = [];
    const unwatched: string[] = [];
    let next = 0;
    const value: WakeDeps = {
      now: () => Date.now(),
      wake: vi.fn(async (_wake, message) => (woken.push(message), 'started' as const)),
      tellQuiet: vi.fn(async () => undefined),
      watch: vi.fn(async () => looks[Math.min(next++, looks.length - 1)]!),
      tellUnwatched: vi.fn(async (_wake, message) => void unwatched.push(message)),
    };
    return { value, woken, unwatched };
  }

  // The wait's file is written to disk, which takes real I/O: fake timers are advanced while waiting for it, so the watch starts.
  async function arm(wake: Wake, value: WakeDeps): Promise<void> {
    vi.useFakeTimers();
    const arming = armWake(wake, value);
    await vi.waitFor(() => expect(value.watch).toHaveBeenCalled(), { timeout: 10_000, interval: 5 });
    await arming;
  }
  // Moves the clock on, then waits until the real I/O that a wake needs has finished.
  async function advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
  }
  const settle = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 5 });

  it('wakes once on success with the checks it saw, and never again', async () => {
    const { value, woken } = deps([
      { outcome: 'pending', facts: '' },
      { outcome: 'passed', facts: '1 check passed: unit' },
    ]);
    await arm(wakeOf({ ci: { ref: SHA } }), value);
    await advance(30_000);
    await settle(() => expect(woken).toHaveLength(1));
    await advance(60 * 60_000);
    await advance(60 * 60_000);
    expect(woken).toHaveLength(1);
    expect(woken[0]).toContain('1 check passed: unit');
    expect(woken[0]).toContain('passed');
    vi.useRealTimers();
  });

  it('wakes on failure too, with the failing check named', async () => {
    const { value, woken } = deps([{ outcome: 'failed', facts: 'Failed: unit (failure) https://example.invalid/unit' }]);
    await arm(wakeOf({ ci: { ref: SHA } }), value);
    await settle(() => expect(woken).toHaveLength(1));
    expect(woken[0]).toContain('Failed: unit');
    expect(woken[0]).toContain('failed');
    vi.useRealTimers();
  });

  it('says when no checks have started after fifteen minutes, once', async () => {
    const { value, woken } = deps([{ outcome: 'no_checks', facts: '' }]);
    await arm(wakeOf({ ci: { ref: SHA } }), value);
    await advance(14 * 60_000);
    expect(woken).toHaveLength(0);
    await advance(2 * 60_000);
    await settle(() => expect(woken).toHaveLength(1));
    expect(woken[0]).toMatch(/No checks have started/);
    await advance(60 * 60_000);
    expect(woken).toHaveLength(1);
    vi.useRealTimers();
  });

  it('a Mac that slept past the fifteen minutes says so within about 30 seconds of waking', async () => {
    const start = Date.now();
    const { value, woken } = deps([{ outcome: 'no_checks', facts: '' }]);
    await arm(wakeOf({ ci: { ref: SHA }, armedAt: start }), value);
    // The clock jumps while the timers are asleep, as it does when the lid is closed for an hour.
    vi.setSystemTime(start + 60 * 60_000);
    await advance(30_000);
    await settle(() => expect(woken).toHaveLength(1));
    expect(woken[0]).toMatch(/No checks have started/);
    vi.useRealTimers();
  });

  it('tells the person once when gh stops working, and keeps watching', async () => {
    const { value, woken, unwatched } = deps([
      { outcome: 'unavailable', facts: '', message: 'The GitHub CLI (gh) is not signed in.' },
      { outcome: 'unavailable', facts: '', message: 'The GitHub CLI (gh) is not signed in.' },
      { outcome: 'passed', facts: '1 check passed: unit' },
    ]);
    await arm(wakeOf({ ci: { ref: SHA } }), value);
    await advance(10 * 60_000);
    await settle(() => expect(woken).toHaveLength(1));
    expect(unwatched).toHaveLength(1);
    expect(unwatched[0]).toMatch(/not signed in/);
    vi.useRealTimers();
  });

  it('wakes on an address that shows the expected version', async () => {
    const { value, woken } = deps([
      { outcome: 'pending', facts: '' },
      { outcome: 'passed', facts: 'https://app.example.com/ shows "2.3.1".' },
    ]);
    await arm(wakeOf({ address: { url: 'https://app.example.com/', expect: '2.3.1' } }), value);
    await advance(30_000);
    await settle(() => expect(woken).toHaveLength(1));
    expect(woken[0]).toContain('shows "2.3.1"');
    vi.useRealTimers();
  });

  it('a wait that is on disk after a restart is watched again', async () => {
    const wake = wakeOf({ ci: { ref: SHA } });
    await saveWake(wake);
    const saved = await loadWake('s-ci');
    expect(saved?.ci).toEqual({ ref: SHA });
    const { value, woken } = deps([{ outcome: 'passed', facts: '1 check passed: unit' }]);
    await armWake(saved!, value);
    await vi.waitFor(() => expect(woken).toHaveLength(1), { timeout: 10_000, interval: 5 });
  });
});
