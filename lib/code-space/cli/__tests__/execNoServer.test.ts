import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { withCassette } from '@/lib/agent/providers/cassette';
import { EXIT, parseExecArgs, runExec, type ExecDeps } from '../exec';
import { createInProcessFetch, IN_PROCESS_ORIGIN } from '../inProcessFetch';

// The model's replies here are a fixed list, with none for the question whether the person asked for a change. They did.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));

// The independent check after a run is a model call made without the cassette's transport, so a recording cannot answer it.
// These tests replace only that check, and say so in its note; every other model turn is replayed.
vi.mock('@/lib/code-space/runtime/independentTests/tester', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/code-space/runtime/independentTests/tester')>();
  return {
    ...real,
    testIndependently: vi.fn(async () => ({ status: 'nothing_to_check' as const, points: [], held: [], faults: [], open: [], probes: {}, outputs: {}, note: 'Replaced in this test: the independent check is not recorded.' })),
  };
});

// `codoptic exec --no-server` with no server started. The model is replayed from a cassette, so no provider and no
// network are used. The approval cassette was recorded from the scripted turns below; re-record it with
// CODOPTIC_RERECORD_CASSETTE=1 after an intended change to the prompt or the tools.
const CHECK_FIXTURE = path.resolve(process.cwd(), 'lib/code-space/runtime/__tests__/fixtures/code-run-check.cassette.jsonl');
const APPROVAL_FIXTURE = path.resolve(process.cwd(), 'lib/code-space/cli/__tests__/fixtures/exec-approval.cassette.jsonl');
const TASK = 'Set answer to 42 in src.ts and check it.';

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

/** Under approval_required the check command needs a yes nobody can give, so the run is told no and finishes without it. */
const APPROVAL_SCRIPT: AssistantTurn[] = [
  turn({ text: 'Running the check.', toolCalls: [{ id: 'call_declare', name: 'declare_work', input: { kind: 'other' } }, { id: 'call_check', name: 'run_command', input: { command: 'npm', args: ['test'], reason: 'Check answer is 42.' } }] }),
  // A completion is refused while a step it asked for was refused, so the model answers the refusal twice before it is taken.
  turn({ toolCalls: [{ id: 'call_done1', name: 'attempt_completion', input: { success: false, completedOriginalRequest: false, summary: 'The check needed an approval that was declined, so it did not run.' } }] }),
  turn({ toolCalls: [{ id: 'call_done2', name: 'attempt_completion', input: { success: false, completedOriginalRequest: false, summary: 'The check needed an approval that was declined, so it did not run.' } }] }),
  turn({ stopReason: 'end_turn', toolCalls: [{ id: 'call_done3', name: 'attempt_completion', input: { success: false, completedOriginalRequest: false, summary: 'The check needed an approval that was declined, so it did not run.' } }] }),
];

async function makeProject(): Promise<string> {
  const dir = await mkdtemp(path.join(process.cwd(), '.tmp-exec-no-server-'));
  await writeFile(path.join(dir, 'src.ts'), 'export const answer = 1;\n', 'utf8');
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { test: 'node check.js' } }, null, 2), 'utf8');
  await writeFile(
    path.join(dir, 'check.js'),
    ["const fs = require('fs');", "const source = fs.readFileSync('src.ts', 'utf8');", "if (!source.includes('answer = 42')) { console.error('answer is not 42'); process.exit(1); }", "console.log('check passed');", ''].join('\n'),
    'utf8',
  );
  return dir;
}

function scriptedLive(turns: AssistantTurn[]) {
  const queue = [...turns];
  setLiveTurnForTests(async function* () {
    const next = queue.shift();
    if (!next) throw new Error('scripted turns exhausted');
    if (next.text) yield { type: 'text_delta', delta: next.text };
    yield { type: 'final', turn: next };
  });
}

const projects: string[] = [];
afterEach(async () => {
  setLiveTurnForTests(null);
  vi.restoreAllMocks();
  for (const dir of projects.splice(0)) await rm(dir, { recursive: true, force: true });
});

function execDeps(stdout: string[], stderr: string[]): ExecDeps {
  return {
    fetch: createInProcessFetch(),
    now: Date.now,
    stdout: (text) => void stdout.push(text),
    stderr: (text) => void stderr.push(text),
    headers: () => ({}),
    creds: { providerId: 'openai', apiKey: 'test-key', model: 'test' },
  };
}

describe('codoptic exec --no-server: arguments', () => {
  const parse = (args: string[]) => parseExecArgs(args, {}, '/work/project');

  it('runs in this process, so the address is the in-process one and needs no local server', () => {
    const result = parse(['--no-server', 'fix the bug']);
    expect(result.ok && result.options).toMatchObject({ noServer: true, baseUrl: IN_PROCESS_ORIGIN, prompt: 'fix the bug' });
  });

  it('refuses a named server with --no-server, and waiting for a browser answer', () => {
    expect(parse(['--no-server', '--base-url', 'http://localhost:3000', 'x']).ok).toBe(false);
    expect(parse(['--no-server', '--on-approval', 'wait', 'x']).ok).toBe(false);
  });

  it('leaves the server path as it was: without --no-server the address must be this machine', () => {
    expect(parse(['--base-url', 'https://example.com', 'x']).ok).toBe(false);
    expect(parse(['x'])).toMatchObject({ ok: true, options: { noServer: false } });
  });
});

describe('codoptic exec --no-server: transport', () => {
  it('answers only the Codoptic routes, in this process, and refuses any other address', async () => {
    const fetchInProcess = createInProcessFetch();
    await expect(fetchInProcess('http://127.0.0.1:3000/api/code-space/agent', { method: 'POST' })).rejects.toThrow(/only answers/);
    const unknown = await fetchInProcess(`${IN_PROCESS_ORIGIN}/api/code-space/nothing-here`, { method: 'POST' });
    expect(unknown.status).toBe(404);
  });
});

describe('codoptic exec --no-server: a run with a recorded model', () => {
  it('edits, checks and completes with exit 0, JSON output, no server and no network', async () => {
    const project = await makeProject();
    projects.push(project);
    const networkSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            throw new Error('network must not be used by --no-server');
    });
    setLiveTurnForTests(async function* () {
      throw new Error('live provider must not be called during replay');
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    const parsed = parseExecArgs(['--no-server', '--output-format', 'json', '--cwd', project, TASK], {}, project);
    if (!parsed.ok) throw new Error('error' in parsed ? parsed.error : 'help');

    const code = await withCassette({ replay: CHECK_FIXTURE, match: 'path' }, () => runExec(parsed.options, execDeps(stdout, stderr)));

    expect(code).toBe(EXIT.ok);
    const summary = JSON.parse(stdout.join('')) as { subtype: string; is_error: boolean; exit_code: number; result: string; num_tool_calls: number };
    expect(summary).toMatchObject({ subtype: 'success', is_error: false, exit_code: 0 });
    expect(summary.result).toContain('Set answer to 42; the check passes.');
    expect(await readFile(path.join(project, 'src.ts'), 'utf8')).toContain('answer = 42');
    expect(networkSpy).not.toHaveBeenCalled();
  });

  it('declines the approval in this process, finishes without the step, and exits 3', async () => {
    const project = await makeProject();
    projects.push(project);
    const networkSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('network must not be used by --no-server');
    });
    setLiveTurnForTests(async function* () {
      throw new Error('live provider must not be called during replay');
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    const parsed = parseExecArgs(['--no-server', '--output-format', 'json', '--autonomy', 'approval_required', '--cwd', project, TASK], {}, project);
    if (!parsed.ok) throw new Error('error' in parsed ? parsed.error : 'help');

    const code = await withCassette({ replay: APPROVAL_FIXTURE, match: 'path' }, () => runExec(parsed.options, execDeps(stdout, stderr)));

    expect(code).toBe(EXIT.approval);
    const summary = JSON.parse(stdout.join('')) as { subtype: string; exit_code: number; permission_denials: Array<{ tool: string }> };
    expect(summary).toMatchObject({ subtype: 'approval_required', exit_code: EXIT.approval });
    expect(summary.permission_denials.map((item) => item.tool)).toEqual(['run_command']);
    expect(networkSpy).not.toHaveBeenCalled();
  });
});

// Records the approval cassette from the scripted turns. Runs only with CODOPTIC_RERECORD_CASSETTE=1; it makes no live call.
describe.runIf(process.env.CODOPTIC_RERECORD_CASSETTE === '1')('re-record', () => {
  it('writes the approval cassette from the scripted turns', async () => {
    const project = await makeProject();
    projects.push(project);
    scriptedLive(APPROVAL_SCRIPT);
    await mkdir(path.dirname(APPROVAL_FIXTURE), { recursive: true });
    await rm(APPROVAL_FIXTURE, { force: true });
    const parsed = parseExecArgs(['--no-server', '--output-format', 'json', '--autonomy', 'approval_required', '--cwd', project, TASK], {}, project);
    if (!parsed.ok) throw new Error('error' in parsed ? parsed.error : 'help');
    const recordCode = await withCassette({ record: APPROVAL_FIXTURE }, () => runExec(parsed.options, execDeps([], [])));
    expect(recordCode).toBe(EXIT.approval);
    setLiveTurnForTests(null);
    expect(await readFile(APPROVAL_FIXTURE, 'utf8')).not.toBe('');
  });
});

