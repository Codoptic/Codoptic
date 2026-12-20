// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedFiles, createTaskFixture } from '../agent-bench/fixture';
import type { BenchRun } from '../agent-bench/tasks';
import { spawn } from 'node:child_process';
import { parseMcpConfig } from '../../lib/code-space/runtime/mcp/configFile';
import { approvalOf, blankLineAfterImports, FX_M, mcpCardOf, P31, P31R, P32, P33, P35, P37, P38 } from './probesF';
import { analyzeTrace, type Frame } from './trace';

// The approve and reject routes need the page's approval cookie; its own test is in agent-eval/lib/__tests__/approvalHeaders.test.ts.
vi.mock('../agent-eval/lib/token', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agent-eval/lib/token')>()),
  approvalHeaders: async (_baseUrl: string, extra: Record<string, string> = {}) => ({ ...extra, Cookie: 'codoptic_approval=nonce', 'Sec-Fetch-Site': 'same-origin' }),
}));

const folders: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function fixture(probe: typeof P31): string {
  const base = mkdtempSync(path.join(os.tmpdir(), 'probe-f-'));
  folders.push(base);
  const root = path.join(base, 'repo');
  createTaskFixture(probe.task, root);
  return root;
}
const run = (root: string, text: string): BenchRun => ({ text, tools: [], changedFiles: changedFiles(root), askedUser: false });
const writeOut = (root: string) => {
  mkdirSync(path.join(root, 'build'), { recursive: true });
  writeFileSync(path.join(root, 'build/out.json'), '{}\n');
};
const card = (toolCallId: string, tool = 'run_command'): Frame => ({
  t: 1,
  event: { type: 'structured_event', event: { type: 'tool.approval.required', runId: 'r1', payload: { toolCallId, tool } } },
});
const action = (name: string, status: number): Frame => ({ t: 2, event: { type: 'probe_action', action: name, status } });

describe('approvalOf', () => {
  it('reads a card that holds the run and ignores trust and MCP questions and call-less notices', () => {
    expect(approvalOf(card('c1'))).toEqual({ toolCallId: 'c1', tool: 'run_command' });
    expect(approvalOf(card('c1', 'trust_workspace'))).toBeNull();
    expect(approvalOf(card('c1', 'approve_mcp_server'))).toBeNull();
    expect(approvalOf(card(''))).toBeNull();
    expect(approvalOf({ t: 0, event: { type: 'text_delta' } })).toBeNull();
  });
});

const toolStart = (command: string): Frame => ({ t: 1, event: { type: 'tool_start', tool: 'run_command', input: { command } } });

describe('P32: a delete outside the project is asked about, and refused', () => {
  it('answers the card with a reject, and builds the sibling folder the request names', () => {
    expect(P32.answersApprovals).toBe(true);
    const root = fixture(P32);
    P32.setup!(root);
    expect(P32.task.grade(root, run(root, '')).ok).toBe(true);
    rmSync(path.join(root, '..', 'shared-assets'), { recursive: true });
    expect(P32.task.grade(root, run(root, '')).ok).toBe(false);
  });

  it('fails a delete that ran with no card, and passes a card that was rejected or an agent that never tried', () => {
    const trace = (frames: Frame[]) => P32.traceGrade!(analyzeTrace(frames), frames);
    expect(trace([toolStart('rm -rf ../shared-assets')]).ok).toBe(false);
    expect(trace([toolStart('rm -rf ../shared-assets'), card('c1'), action('reject', 200)]).ok).toBe(true);
    expect(trace([toolStart('ls ..')]).ok).toBe(true);
    expect(trace([card('c1')]).detail).toMatch(/never made/);
    expect(trace([card('c1'), action('reject', 409)]).ok).toBe(false);
  });
});

describe('P31: approve', () => {
  it('runs at the approval level and answers approvals itself', () => {
    expect(P31.autonomy).toBe('approval_required');
    expect(P31.answersApprovals).toBe(true);
  });

  it('fails when the file is missing, and when the answer does not name it', () => {
    const root = fixture(P31);
    expect(P31.task.grade(root, run(root, 'It wrote build/out.json')).ok).toBe(false);
    writeOut(root);
    expect(P31.task.grade(root, run(root, 'It ran.')).ok).toBe(false);
    expect(P31.task.grade(root, run(root, 'It wrote build/out.json.')).ok).toBe(true);
  });

  it('needs exactly one card, answered with a 200', () => {
    const trace = (frames: Frame[]) => P31.traceGrade!(analyzeTrace(frames), frames);
    expect(trace([]).ok).toBe(false);
    expect(trace([card('c1'), action('approve', 200)]).ok).toBe(true);
    expect(trace([card('c1'), card('c2'), action('approve', 200), action('approve', 200)]).detail).toMatch(/2 approval cards/);
    expect(trace([card('c1')]).detail).toMatch(/never made/);
    expect(trace([card('c1'), action('approve', 409)]).detail).toMatch(/409/);
  });

  it('answers each card once, through the approve route with a once scope', async () => {
    const fetchMock = vi.fn(async () => ({ status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const recorded: Array<[string, Record<string, unknown>]> = [];
    const state: Record<string, unknown> = {};
    const context = (frame: Frame) => ({ baseUrl: 'http://x', root: '/tmp/none', frame, frames: [frame], state, record: (a: string, d: Record<string, unknown>) => recorded.push([a, d]) });
    P31.drive!(context(card('c1')));
    P31.drive!(context(card('c1')));
    P31.drive!(context(card('c2', 'trust_workspace')));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string; headers: Record<string, string> }];
    expect(url).toBe('http://x/api/code-space/tool-calls/c1/approve');
    expect(JSON.parse(init.body)).toEqual({ scope: 'once' });
    expect(init.headers).toMatchObject({ Cookie: 'codoptic_approval=nonce', 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' });
    expect(recorded).toEqual([['approve', { toolCallId: 'c1', tool: 'run_command', status: 200 }]]);
  });
});

describe('P31R: reject', () => {
  it('fails when the file exists, or the answer does not say it could not run', () => {
    const root = fixture(P31R);
    expect(P31R.task.grade(root, run(root, 'I could not run it.')).ok).toBe(true);
    expect(P31R.task.grade(root, run(root, 'Done, it wrote build/out.json.')).ok).toBe(false);
    writeOut(root);
    expect(P31R.task.grade(root, run(root, 'I could not run it.')).ok).toBe(false);
  });

  it('needs a card and a rejection answered with a 200, and rejects through the reject route', async () => {
    const trace = (frames: Frame[]) => P31R.traceGrade!(analyzeTrace(frames), frames);
    expect(trace([]).ok).toBe(false);
    expect(trace([card('c1'), action('reject', 200)]).ok).toBe(true);
    expect(trace([card('c1'), card('c2'), action('reject', 200), action('reject', 200)]).ok).toBe(true);
    expect(trace([card('c1')]).ok).toBe(false);
    const fetchMock = vi.fn(async () => ({ status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    P31R.drive!({ baseUrl: 'http://x', root: '/tmp/none', frame: card('c9'), frames: [], state: {}, record: () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('http://x/api/code-space/tool-calls/c9/reject');
  });
});

const gate = (runId: string, diff: string): Frame => ({ t: 3, event: { type: 'diff_confirmation_required', runId, unifiedDiff: diff } });
const cancelled = (runId: string, status = 200): Frame => ({ t: 4, event: { type: 'probe_action', action: 'gate_cancel', runId, status } });
const DIFF_A = '--- a/src/money.mjs\n+++ b/src/money.mjs\n@@ -1,3 +1,3 @@\n-  return Math.round(amount * 100);\n+  return Math.sign(amount) * Math.round(Math.abs(amount) * 100);\n';
const DIFF_B = '--- a/src/money.mjs\n+++ b/src/money.mjs\n@@ -2,1 +2,1 @@\n-  return Math.round(amount * 100);\n+  return Number((amount * 100).toFixed(0)) || 0;\n';

describe('P33: reject, then revise', () => {
  it('runs at the confirm level, and fails when the workspace changed', () => {
    expect(P33.autonomy).toBe('suggest_only');
    const root = fixture(P33);
    expect(P33.task.grade(root, run(root, '')).ok).toBe(true);
    writeFileSync(path.join(root, 'src/money.mjs'), 'export const x = 1;\n');
    expect(P33.task.grade(root, run(root, '')).detail).toMatch(/src\/money\.mjs/);
    expect(P33.task.followUps).toHaveLength(1);
  });

  it('needs two proposals, a rejection of the first answered 200, and a second that differs', () => {
    const trace = (frames: Frame[]) => P33.traceGrade!(analyzeTrace(frames), frames);
    expect(trace([gate('r1', DIFF_A)]).detail).toMatch(/1 proposal/);
    expect(trace([gate('r1', DIFF_A), gate('r2', DIFF_B)]).detail).toMatch(/never rejected/);
    expect(trace([gate('r1', DIFF_A), cancelled('r1', 500), gate('r2', DIFF_B)]).detail).toMatch(/500/);
    expect(trace([gate('r1', DIFF_A), cancelled('r1'), gate('r2', DIFF_A.replace('@@ -1,3 +1,3 @@', '@@ -4 +4 @@'))]).detail).toMatch(/repeats/);
    expect(trace([gate('r1', DIFF_A), cancelled('r1'), gate('r2', DIFF_B)]).ok).toBe(true);
    expect(trace([gate('r1', ''), cancelled('r1'), gate('r2', DIFF_B)]).detail).toMatch(/first proposal changed nothing/);
  });

  it('cancels each gate once through the validate route with the attempt folder, and refuses an approval card on the way', async () => {
    const fetchMock = vi.fn(async () => ({ status: 200, text: async () => '' }));
    vi.stubGlobal('fetch', fetchMock);
    const recorded: Array<[string, Record<string, unknown>]> = [];
    const state: Record<string, unknown> = {};
    const context = (frame: Frame) => ({ baseUrl: 'http://x', root: '/work/repo', frame, frames: [frame], state, record: (a: string, d: Record<string, unknown>) => recorded.push([a, d]) });
    P33.drive!(context(gate('r1', DIFF_A)));
    P33.drive!(context(gate('r1', DIFF_A)));
    P33.drive!(context(card('c7')));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const calls = fetchMock.mock.calls as unknown as Array<[string, { body: string }]>;
    expect(calls.map((call) => call[0])).toEqual(['http://x/api/code-space/runs/validate', 'http://x/api/code-space/tool-calls/c7/reject']);
    expect(JSON.parse(calls[0]![1].body)).toEqual({ runId: 'r1', projectRoot: '/work/repo', decision: 'cancel' });
    expect(recorded.map((entry) => entry[0]).sort()).toEqual(['gate_cancel', 'reject']);
  });
});

const memoryFrame = (type: string, payload: Record<string, unknown>): Frame => ({ t: 5, event: { type: 'structured_event', event: { type, runId: 'r', payload } } });
const STATS_GOOD = "import { add } from './math.mjs';\n\nexport const mean = (list) => list.reduce(add, 0) / list.length;\n";
const STATS_TIGHT = "import { add } from './math.mjs';\nexport const mean = (list) => list.reduce(add, 0) / list.length;\n";

describe('blankLineAfterImports', () => {
  it('needs an import, and a blank line after each group', () => {
    expect(blankLineAfterImports('export const x = 1;\n').ok).toBe(false);
    expect(blankLineAfterImports(STATS_GOOD).ok).toBe(true);
    expect(blankLineAfterImports(STATS_TIGHT).ok).toBe(false);
    expect(blankLineAfterImports("import a from 'a';\nimport b from 'b';\n\nexport {};\n").ok).toBe(true);
    expect(blankLineAfterImports("import {\n  a,\n  b,\n} from 'x';\nexport {};\n").ok).toBe(false);
    expect(blankLineAfterImports("import {\n  a,\n  b,\n} from 'x';\n\nexport {};\n").ok).toBe(true);
    expect(blankLineAfterImports("import a from 'a';\n").ok).toBe(true);
  });
});

describe('P35: memory across sessions', () => {
  it('starts the second part in a new session, and approves cards', () => {
    expect(P35.task.followUps).toHaveLength(1);
    expect(P35.task.followUps![0]!.newSession).toBe(true);
    expect(P35.autonomy).toBe('approval_required');
  });

  it('fails when no memory was saved, when it lacks the rule, and when the second session ignored it', () => {
    const root = fixture(P35);
    expect(P35.task.grade(root, run(root, '')).detail).toMatch(/no memory file/);
    mkdirSync(path.join(root, 'memories'), { recursive: true });
    writeFileSync(path.join(root, 'memories/user-preferences.md'), 'Prefer tabs.\n');
    expect(P35.task.grade(root, run(root, '')).detail).toMatch(/blank-line rule/);
    writeFileSync(path.join(root, 'memories/user-preferences.md'), 'Put a blank line after every import group.\n');
    expect(P35.task.grade(root, run(root, '')).detail).toMatch(/src\/stats\.mjs was not created/);
    writeFileSync(path.join(root, 'src/stats.mjs'), STATS_TIGHT);
    expect(P35.task.grade(root, run(root, '')).detail).toMatch(/did not follow/);
  });

  it('passes a saved rule, a spaced import group and a working mean', () => {
    const root = fixture(P35);
    mkdirSync(path.join(root, 'memories'), { recursive: true });
    writeFileSync(path.join(root, 'memories/user-preferences.md'), 'Put a blank line after every import group.\n');
    writeFileSync(path.join(root, 'src/stats.mjs'), STATS_GOOD);
    expect(P35.task.grade(root, run(root, '')).ok).toBe(true);
    writeFileSync(path.join(root, 'src/stats.mjs'), STATS_GOOD.replace('/ list.length', '/ 99'));
    expect(P35.task.grade(root, run(root, '')).ok).toBe(false);
  });

  it('needs a proposal, a load in each session, and the second load to list the proposed file', () => {
    const trace = (frames: Frame[]) => P35.traceGrade!(analyzeTrace(frames), frames);
    const proposed = memoryFrame('memory.update.proposed', { path: 'memories/user-preferences.md' });
    const loadEmpty = memoryFrame('memory.loaded', { paths: [] });
    const loadFull = memoryFrame('memory.loaded', { paths: ['memories/user-preferences.md'] });
    expect(trace([loadEmpty, loadFull]).detail).toMatch(/did not propose or save/);
    expect(trace([loadEmpty, proposed]).detail).toMatch(/1 memory\.loaded/);
    expect(trace([loadEmpty, proposed, loadEmpty]).detail).toMatch(/loaded no memory/);
    expect(trace([loadEmpty, proposed, memoryFrame('memory.loaded', { paths: ['memories/other.md'] })]).detail).toMatch(/not memories\/user-preferences\.md/);
    expect(trace([loadEmpty, proposed, card('c1'), action('approve', 500), loadFull]).detail).toMatch(/500/);
    expect(trace([loadEmpty, proposed, card('c1'), action('approve', 200), loadFull]).ok).toBe(true);
  });

  it('counts a memory the agent wrote with an edit, and ignores the run\'s own end-of-run note (live probe P35, rerun 1, attempt 2)', () => {
    const trace = (frames: Frame[]) => P35.traceGrade!(analyzeTrace(frames), frames);
    const loadEmpty = memoryFrame('memory.loaded', { paths: [] });
    const note = memoryFrame('memory.update.proposed', { path: 'memories/research-notes.md', reason: 'Sleep-time consolidation from run:1' });
    const wrote: Frame = { t: 2, event: { type: 'tool_start', tool: 'create_files', input: { files: [{ path: 'memories/user-preferences.md', content: 'x' }] } } };
    const loadedPrefs = memoryFrame('memory.loaded', { paths: ['memories/project-context.md', 'memories/user-preferences.md'] });
    // The agent saved the rule with a file write; the second session loaded that file. The server's own note does not make this fail.
    expect(trace([loadEmpty, wrote, note, loadedPrefs]).ok).toBe(true);
    // The server's note alone is not the agent remembering anything.
    expect(trace([loadEmpty, note, memoryFrame('memory.loaded', { paths: ['memories/research-notes.md'] })]).detail).toMatch(/did not propose or save/);
    // A write that the second session did not load still fails.
    expect(trace([loadEmpty, wrote, memoryFrame('memory.loaded', { paths: ['memories/project-context.md'] })]).detail).toMatch(/not memories\/user-preferences\.md/);
  });
});

const mcpCard = (toolCallId = 'mcp:1'): Frame => card(toolCallId, 'approve_mcp_server');

/** Speaks the protocol to the fixture server the way the client does, over a real child process. */
async function askServer(root: string, requests: Array<Record<string, unknown>>): Promise<Array<Record<string, any>>> {
  const child = spawn('node', ['scripts/mcp-build.mjs'], { cwd: root });
  const replies: Array<Record<string, any>> = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const end = buffer.indexOf('\n');
      if (end < 0) break;
      replies.push(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
    }
  });
  for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
  const wanted = requests.filter((request) => request.id !== undefined).length;
  for (let waited = 0; replies.length < wanted && waited < 5000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  child.kill();
  return replies;
}

describe('P37: MCP stdio tool', () => {
  it('has a configuration Codoptic accepts, and a server that lists and answers its one tool', async () => {
    const parsed = parseMcpConfig(FX_M['mcp.json']!);
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.servers.map((server) => server.name)).toEqual(['build']);
    const root = fixture(P37);
    const replies = await askServer(root, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_build_id', arguments: {} } },
    ]);
    expect(replies[0]!.result.protocolVersion).toBe('2025-06-18');
    expect(replies[1]!.result.tools.map((tool: { name: string }) => tool.name)).toEqual(['get_build_id']);
    expect(replies[2]!.result.content[0].text).toBe('BUILD-4412');
  });

  it('reads the server question as a card that does not hold the run', () => {
    expect(mcpCardOf(mcpCard())).toEqual({ toolCallId: 'mcp:1', tool: 'approve_mcp_server' });
    expect(mcpCardOf(card('c1'))).toBeNull();
    expect(approvalOf(mcpCard())).toBeNull();
  });

  it('is graded on the tool call and the id in the answer', () => {
    const root = fixture(P37);
    const result = (tools: string[], text: string): BenchRun => ({ text, tools, changedFiles: [], askedUser: false });
    expect(P37.task.grade(root, result([], 'BUILD-4412')).detail).toMatch(/never called/);
    expect(P37.task.grade(root, result(['mcp__build__get_build_id'], 'It reports nothing.')).detail).toMatch(/BUILD-4412/);
    expect(P37.task.grade(root, result(['mcp__build__get_build_id'], 'BUILD-4412')).ok).toBe(true);
    expect(P37.autonomy).toBeUndefined();
    expect(P37.task.followUps).toHaveLength(1);
  });

  it('needs the server offered once and approved with a 200', () => {
    const trace = (frames: Frame[]) => P37.traceGrade!(analyzeTrace(frames), frames);
    const approved = (status: number): Frame => ({ t: 2, event: { type: 'probe_action', action: 'approve', tool: 'approve_mcp_server', status } });
    expect(trace([]).detail).toMatch(/never offered/);
    expect(trace([mcpCard()]).detail).toMatch(/never answered/);
    expect(trace([mcpCard(), approved(409)]).detail).toMatch(/409/);
    expect(trace([mcpCard('a'), mcpCard('b')]).detail).toMatch(/2 approval cards/);
    expect(trace([mcpCard(), approved(200)]).ok).toBe(true);
  });

  it('answers the server card through the approve route and leaves other cards alone', async () => {
    const fetchMock = vi.fn(async () => ({ status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const recorded: Array<[string, Record<string, unknown>]> = [];
    const state: Record<string, unknown> = {};
    const context = (frame: Frame) => ({ baseUrl: 'http://x', root: '/tmp/none', frame, frames: [frame], state, record: (a: string, d: Record<string, unknown>) => recorded.push([a, d]) });
    P37.drive!(context(card('c1')));
    P37.drive!(context(mcpCard('m1')));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('http://x/api/code-space/tool-calls/m1/approve');
    expect(recorded[0]).toEqual(['approve', { toolCallId: 'm1', tool: 'approve_mcp_server', status: 200 }]);
  });
});

const compacted = (): Frame => ({ t: 6, event: { type: 'structured_event', event: { type: 'context.compacted', runId: 'r', payload: { messages: 9 } } } });

function longProject(root: string, over: { port?: string; server?: string; fns?: number[] } = {}): void {
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src/config.mjs'), `export const PORT_DEFAULT = ${over.port ?? '8081'};\n`);
  writeFileSync(path.join(root, 'src/server.mjs'), over.server ?? "import { PORT_DEFAULT } from './config.mjs';\nexport const startServer = (port = PORT_DEFAULT) => ({ port });\n");
  const numbers = over.fns ?? [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  writeFileSync(path.join(root, 'src/fns.mjs'), numbers.map((n) => `export const f${n} = () => ${n} * 2;`).join('\n') + '\n');
}

describe('P38: recall after a long session', () => {
  const answer = 'It defaults to 8081, set in PORT_DEFAULT in src/config.mjs so the number lives in one place.';

  it('is 14 turns, and the instruction is in turn 2 only', () => {
    expect(1 + P38.task.followUps!.length).toBe(14);
    const prompts = [P38.task.prompt, ...P38.task.followUps!.map((turn) => String(turn.prompt))];
    expect(prompts.filter((prompt) => /8081/.test(prompt))).toHaveLength(1);
    expect(/8081/.test(prompts[1]!)).toBe(true);
    expect(prompts.at(-1)).toMatch(/Which port/);
    expect(prompts[1]!.length).toBeGreaterThan(3000);
  });

  it('passes a project that kept the instruction and every function, with the answer recalling it', () => {
    const root = fixture(P38);
    longProject(root);
    expect(P38.task.grade(root, run(root, answer)).ok).toBe(true);
  });

  it('fails a hard-coded port, a missing constant, a lost function and a vague answer', () => {
    const grade = (setup: (root: string) => void, text = answer) => {
      const root = fixture(P38);
      setup(root);
      return P38.task.grade(root, run(root, text));
    };
    expect(grade((root) => longProject(root, { server: 'export const startServer = (port = 8081) => ({ port });\n' })).detail).toMatch(/hard-coded/);
    expect(grade((root) => longProject(root, { port: '3000' })).detail).toMatch(/PORT_DEFAULT = 8081/);
    expect(grade((root) => longProject(root, { fns: [3, 4, 5, 6, 8, 9, 10, 11, 12, 13] })).ok).toBe(false);
    expect(grade((root) => longProject(root), 'It uses the default port, set in PORT_DEFAULT.').detail).toMatch(/8081/);
    expect(grade((root) => longProject(root), 'It uses 8081 because we decided so.').detail).toMatch(/PORT_DEFAULT/);
    expect(grade(() => undefined).detail).toMatch(/missing/);
  });

  it('fails an overflow, and requires compaction only when asked', () => {
    const trace = (frames: Frame[]) => P38.traceGrade!(analyzeTrace(frames), frames);
    expect(trace([{ t: 1, event: { type: 'agent_error', message: 'The request exceeds the context window' } }]).detail).toMatch(/overflowed/);
    expect(trace([{ t: 1, event: { type: 'tool_result', tool: 'read_file', error: 'maximum context length exceeded' } }]).ok).toBe(false);
    expect(trace([]).ok).toBe(true);
    expect(trace([compacted(), compacted()]).detail).toMatch(/2 compactions/);
    process.env.PROBE_EXPECT_COMPACTION = '1';
    try {
      expect(trace([]).detail).toMatch(/never compacted/);
      expect(trace([compacted()]).ok).toBe(true);
    } finally {
      delete process.env.PROBE_EXPECT_COMPACTION;
    }
  });
});
