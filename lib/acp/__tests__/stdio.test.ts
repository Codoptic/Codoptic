// @vitest-environment node
// The editor server over real standard input and output. A stand-in editor (fixtures/standInEditor.mjs) starts
// `codoptic acp` as a child process and speaks the protocol to it; a stub of the running server (fixtures/stubCodoptic.mjs)
// answers the routes the server uses. No model is called and no real folder is changed.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const fixtures = path.join(here, 'fixtures');
const TOKEN = 'ACPTEST_TOKEN_0123456789abcdef';

interface Stub {
  url: string;
  log: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}

type StubModule = { startStub: (options: { token: string }) => Promise<Stub> };

let stub: Stub;
let folder: string;
let folder2: string;

beforeAll(async () => {
  const stubPath = path.join(fixtures, 'stubCodoptic.mjs');
  const mod = (await import(/* @vite-ignore */ stubPath)) as StubModule;
  stub = await mod.startStub({ token: TOKEN });
  folder = await mkdtemp(path.join(os.tmpdir(), 'codoptic-acp-a-'));
  folder2 = await mkdtemp(path.join(os.tmpdir(), 'codoptic-acp-b-'));
});

afterAll(async () => {
  await stub?.close();
  await rm(folder, { recursive: true, force: true });
  await rm(folder2, { recursive: true, force: true });
});

interface Report {
  scenario: string;
  failed?: string;
  exitCode?: number | null;
  unparsed: number;
  stderr: string;
  [key: string]: unknown;
}

/** Runs one stand-in scenario, and returns its report. The agent process is the one under test. */
function standIn(scenario: string, extra: Record<string, unknown> = {}): Promise<Report> {
  const options = { repoRoot, baseUrl: stub.url, token: TOKEN, folder, folder2, ...extra };
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [path.join(fixtures, 'standInEditor.mjs'), scenario, JSON.stringify(options)],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120_000, cwd: folder },
      (error, stdout, stderr) => {
        const last = stdout.trim().split('\n').pop() ?? '';
        try {
          const report = JSON.parse(last) as Report;
          report.stderr = report.stderr || stderr.slice(-800);
          resolve(report);
        } catch {
          reject(new Error(`no report from ${scenario}: ${error?.message ?? ''} ${stderr.slice(-800)}`));
        }
      },
    );
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

const runsOf = (kind: string) => stub.log.filter((entry) => entry.kind === kind);

describe('codoptic acp over stdio', () => {
  it('starts, answers initialize with protocol 1, opens a session, and streams the answer', async () => {
    const report = await standIn('basic');
    expect(report.failed).toBeUndefined();
    expect(report.init).toMatchObject({ protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: false, embeddedContext: false } } });
    expect(report.session).toBe(true);
    expect(report.stop).toBe('end_turn');
    expect(report.text).toBe('Hello');
    expect(report.exitCode).toBe(0);
    expect(report.unparsed).toBe(0);
    expect(runsOf('start').some((entry) => entry.prompt === 'say hello')).toBe(true);
  }, 120_000);

  it('asks the person for an approval, and records an allow once', async () => {
    const report = await standIn('approve');
    expect(report.failed).toBeUndefined();
    expect(report.permissionAsked).toBe(1);
    expect(report.stop).toBe('end_turn');
    expect(report.text).toContain('Written.');
    expect(runsOf('approve').map((entry) => (entry.body as { scope: string }).scope)).toContain('once');
  }, 120_000);

  it('records a refusal as a reject, and the run goes on without the step', async () => {
    const report = await standIn('reject');
    expect(report.failed).toBeUndefined();
    expect(report.stop).toBe('end_turn');
    expect(report.text).toContain('Not written.');
    expect(runsOf('reject').length).toBeGreaterThan(0);
  }, 120_000);

  it('stops a long run when the person cancels, and the prompt says cancelled within 5 seconds', async () => {
    const before = runsOf('cancel').length;
    const report = await standIn('cancel');
    expect(report.failed).toBeUndefined();
    expect(report.stop).toBe('cancelled');
    expect(Number(report.cancelMs)).toBeLessThan(5_000);
    expect(runsOf('cancel').length).toBeGreaterThan(before);
  }, 120_000);

  it('stops the run when the editor goes away, and exits', async () => {
    const before = runsOf('cancel').length;
    const report = await standIn('editor-dies');
    expect(report.failed).toBeUndefined();
    expect(report.exitCode).toBe(0);
    await vi.waitFor(() => expect(runsOf('cancel').length).toBeGreaterThan(before), { timeout: 5_000 });
  }, 120_000);

  it('refuses a second run in a folder that is busy, and runs two folders at once', async () => {
    const report = await standIn('two-sessions');
    expect(report.failed).toBeUndefined();
    expect(report.secondError).toBe(-32012);
    expect(report.firstStop).toBe('cancelled');
    expect(report.parallel).toEqual(['end_turn', 'end_turn']);
  }, 120_000);

  it('answers malformed messages with protocol errors and keeps working', async () => {
    const report = await standIn('malformed');
    expect(report.failed).toBeUndefined();
    expect(report.errors).toEqual([-32700, -32600, -32600]);
    expect(report.ids).toEqual([null, null, 7]);
    expect(report.initAfter).toBe(1);
    expect(report.unparsed).toBe(0);
  }, 120_000);

  it('refuses a message of 17 million characters, and then answers the next one', async () => {
    const report = await standIn('large');
    expect(report.failed).toBeUndefined();
    expect(report.tooLarge).toBe(true);
    expect(report.initAfter).toBe(1);
    expect(report.bigStop).toBe('end_turn');
    expect(Number(report.bigText)).toBeGreaterThanOrEqual(200_000);
  }, 120_000);

  it('gives the agent the unsaved text of an attached file, read from the editor', async () => {
    const report = await standIn('unsaved');
    expect(report.failed).toBeUndefined();
    expect(report.readAsked).toBe(true);
    expect(report.stop).toBe('end_turn');
    expect(report.text).toContain('UNSAVED LINE 42');
    // The disk copy differs from the editor's unsaved text, so the chat says so in one line.
    expect(report.text).toContain('has unsaved text in the editor that differs from the disk copy');
  }, 120_000);

  it('says the server is not running, names how to start it, and does so within 5 seconds', async () => {
    const report = await standIn('no-server', { baseUrl: 'http://127.0.0.1:1' });
    expect(report.failed).toBeUndefined();
    expect(report.code).toBe(-32010);
    expect(String(report.message)).toContain('npm run dev');
    expect(Number(report.ms)).toBeLessThan(5_000);
  }, 120_000);

  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('random mix %i: every prompt is answered exactly once and nothing else reaches the editor', async (seed) => {
    const report = await standIn('random', { seed, steps: 10 });
    expect(report.failed).toBeUndefined();
    expect(report.doubled).toBe(false);
    expect(report.answered).toBe(report.sent);
    expect(report.unparsed).toBe(0);
    expect(report.exitCode).toBe(0);
  }, 120_000);
});
