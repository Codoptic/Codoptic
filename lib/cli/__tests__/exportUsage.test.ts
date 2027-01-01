// @vitest-environment node
import { mkdtemp, readdir, rm, stat, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunClient } from '../../code-space/cli/runClient';
import { RunCommandError } from '../../code-space/cli/runClient';
import { collectSessionExport, parseExportArgs, renderMarkdown, runExport, writeExportFile } from '../exportCommand';
import { formatUsage, parseUsageArgs, runUsage } from '../usageCommand';

const PLANTED_KEY = 'sk-fr-PLANTEDKEY0123456789abcdef';
const ENV_SECRET = 'ENVSECRET_TEST_123456789';
const ENV = { CODOPTIC_API_TOKEN: ENV_SECRET };

type Event = { sequence: number; type: string; payload: Record<string, unknown> };

const RUNS = [
  { runId: 'run:200:b', sessionId: 'sess-1', mode: 'code', state: 'completed', startedAt: 2_000, projectName: 'demo' },
  { runId: 'run:100:a', sessionId: 'sess-1', mode: 'ask', state: 'completed', startedAt: 1_000, projectName: 'demo' },
  { runId: 'run:300:c', sessionId: 'other', mode: 'code', state: 'completed', startedAt: 3_000, projectName: 'demo' },
];

/** The request each run holds in its record. run:100:a stores no user-message event, so its request is the only copy. */
const REQUESTS: Record<string, string> = {
  'run:100:a': `first ask, key ${PLANTED_KEY} and ${ENV_SECRET}`,
  'run:200:b': 'add a note',
  'run:300:c': 'not this session',
};

const EVENTS: Record<string, Event[]> = {
  'run:100:a': [
    { sequence: 2, type: 'tool.completed', payload: { tool: 'read_file', output: `contents with ${PLANTED_KEY}` } },
    { sequence: 3, type: 'message.assistant.completed', payload: { content: 'It reads the file.' } },
    { sequence: 4, type: 'run.completed', payload: { filesChanged: [] } },
  ],
  'run:200:b': [
    { sequence: 1, type: 'message.user.created', payload: { content: 'add a note' } },
    { sequence: 2, type: 'message.assistant.completed', payload: { content: 'Added the note.' } },
    { sequence: 3, type: 'run.completed', payload: { filesChanged: [`notes/${PLANTED_KEY}.txt`, 'src/app.ts'] } },
  ],
  'run:300:c': [{ sequence: 1, type: 'message.user.created', payload: { content: 'not this session' } }],
};

/** A stand-in for the run client: the board and the event pages, as the server answers them. */
function fakeClient(): RunClient {
  return {
    board: async () => RUNS,
    json: async (route: string) => {
      const record = /\/runs\/([^/?]+)\?summary=0/.exec(route);
      if (record) {
        const runId = decodeURIComponent(record[1]!);
        return { run: { runId, request: REQUESTS[runId] } };
      }
      const match = /\/runs\/([^/]+)\/events\?after=(\d+)/.exec(route);
      if (!match) throw new Error(`unexpected route ${route}`);
      const after = Number(match[2]);
      const events = (EVENTS[decodeURIComponent(match[1]!)] ?? []).filter((event) => event.sequence > after);
      return { events, nextAfter: null, hasMore: false };
    },
  } as unknown as RunClient;
}

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'codoptic-export-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('codoptic export', () => {
  it('reads the arguments and names the default file in the folder, never a key or a path', () => {
    const parsed = parseExportArgs(['sess-1'], folder);
    expect(parsed).toEqual({ ok: true, options: { sessionId: 'sess-1', file: path.join(folder, 'codoptic-sess-1.md'), json: false } });
    expect(parseExportArgs(['sess-1', '--json'], folder)).toMatchObject({ ok: true, options: { json: true, file: path.join(folder, 'codoptic-sess-1.json') } });
    expect(parseExportArgs([], folder).ok).toBe(false);
    expect(parseExportArgs(['../../etc'], folder).ok).toBe(false);
    expect(parseExportArgs(['a', 'b', 'c'], folder).ok).toBe(false);
  });

  it('writes the session in order, run by run, with no key, no secret value and no tool output', async () => {
    const data = await collectSessionExport(fakeClient(), 'sess-1', ENV, new Date('2027-01-01T00:00:00Z'));
    expect(data.runs.map((run) => run.runId)).toEqual(['run:100:a', 'run:200:b']);
    const text = renderMarkdown(data);
    expect(text).toContain('It reads the file.');
    // The request of run:100:a is there once, though it has no message event.
    expect(text.split('first ask').length - 1).toBe(1);
    expect(text.split('add a note').length - 1).toBe(1);
    expect(text).toContain('Added the note.');
    expect(text).toContain('src/app.ts');
    expect(text).not.toContain('not this session');
    expect(text).not.toContain(PLANTED_KEY);
    expect(text).not.toContain(ENV_SECRET);
    expect(text).not.toContain('contents with');
    expect(text).toContain('[REDACTED]');
  });

  it('holds the same checks in the JSON form, with a planted key in a file name too', async () => {
    const data = await collectSessionExport(fakeClient(), 'sess-1', ENV, new Date());
    const json = JSON.stringify(data, null, 2);
    expect(JSON.parse(json).version).toBe(1);
    expect(json).not.toContain(PLANTED_KEY);
    expect(json).not.toContain(ENV_SECRET);
    expect(json).toContain('notes/[REDACTED].txt');
  });

  it('writes one file with mode 0600, never replaces one, and leaves no temporary file behind', async () => {
    const file = path.join(folder, 'out.md');
    await writeExportFile(file, 'first\n');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await expect(writeExportFile(file, 'second\n')).rejects.toThrow(/already exists/);
    expect(await readFile(file, 'utf8')).toBe('first\n');
    expect((await readdir(folder)).sort()).toEqual(['out.md']);
  });

  it('runs end to end and reports the count; an unknown session is named and exits 2', async () => {
    const out: string[] = [];
    const file = path.join(folder, 'sess.md');
    expect(await runExport(['sess-1', file], { client: fakeClient(), cwd: folder, env: ENV, now: () => new Date(), stdout: (t) => void out.push(t) })).toBe(0);
    expect(out.join('')).toContain('Exported 2 runs');
    expect(await readFile(file, 'utf8')).toContain('Added the note.');
    const missing = runExport(['nope'], { client: fakeClient(), cwd: folder, env: ENV, now: () => new Date(), stdout: () => undefined });
    await expect(missing).rejects.toBeInstanceOf(RunCommandError);
    await expect(missing).rejects.toMatchObject({ exitCode: 2 });
  });
});

describe('codoptic usage', () => {
  it('reads --days and --json, and refuses a day count out of range', () => {
    expect(parseUsageArgs([])).toEqual({ ok: true, days: 30, json: false });
    expect(parseUsageArgs(['--days', '7', '--json'])).toEqual({ ok: true, days: 7, json: true });
    expect(parseUsageArgs(['--days=366']).ok).toBe(true);
    expect(parseUsageArgs(['--days', '0']).ok).toBe(false);
    expect(parseUsageArgs(['--days', '367']).ok).toBe(false);
    expect(parseUsageArgs(['--days', 'many']).ok).toBe(false);
    expect(parseUsageArgs(['--csv']).ok).toBe(false);
  });

  it('prints a table of the page numbers and says so when nothing was used', () => {
    const view = {
      totals: { tokens: 30, inputTokens: 20, outputTokens: 10, usd: 0.5, replies: 1 },
      days: [{ day: '2027-01-01', tokens: 30, inputTokens: 20, outputTokens: 10, usd: 0.5, replies: 1 }],
      models: [{ model: 'm1', provider: 'freerouter', tokens: 30, usd: 0.5, replies: 1 }],
    };
    const text = formatUsage(view, 7);
    expect(text).toContain('2027-01-01');
    expect(text).toContain('$0.5000');
    expect(text).toContain('Usage for the last 7 days');
    expect(formatUsage({ ...view, days: [], totals: { ...view.totals, tokens: 0, replies: 0 } }, 7)).toContain('No usage was recorded');
  });

  it('prints JSON of totals, days and models only: no run id, session id or path', async () => {
    const out: string[] = [];
    const client = {
      json: async () => ({
        totals: { tokens: 30, inputTokens: 20, outputTokens: 10, usd: 0.5, replies: 1, estimatedShare: 0 },
        days: [{ day: '2027-01-01', tokens: 30, inputTokens: 20, outputTokens: 10, usd: 0.5, replies: 1, runs: 1, toolCalls: 0, byKind: {}, byModel: {}, byAgent: {} }],
        models: [{ model: 'm1', provider: 'freerouter', tokens: 30, usd: 0.5, replies: 1 }],
        projects: [{ project: 'demo', tokens: 30 }],
        filter: { days: 7 },
        choices: {},
      }),
    } as unknown as RunClient;
    expect(await runUsage(['--days', '7', '--json'], { client, stdout: (t) => void out.push(t) })).toBe(0);
    const printed = JSON.parse(out.join(''));
    expect(Object.keys(printed).sort()).toEqual(['days', 'models', 'totals']);
    expect(out.join('')).not.toMatch(/run:|sess/);
  });
});
