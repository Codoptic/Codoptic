/** A name nobody asked to export is not a fault (long run of 3 January 2027: one such complaint cost 24 hidden tests). */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ToolSpec } from '@/lib/agent/providers';
import { notOffered } from '../notOffered';
import { testIndependently } from '../tester';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);

const probe = "import { show } from './codoptic-show.mjs';\nimport server from '../index.js';\nawait show(() => ({ secure: server.IS_LIVE }));";
const why = 'index.js does not export IS_LIVE. The document says it is true in production.';
const base = { request: 'Rebuild index.js as SPEC.md describes.', documents: '| `IS_LIVE` | true in production | the cookie is secure |\n- `start()` (exported)', probe, why };

describe('names a complaint calls missing', () => {
  it('finds one that only describes the inside of a file', () => {
    expect(notOffered(base)).toEqual(['IS_LIVE']);
  });

  it.each([
    ["const mod = require('../index.js');\nshow(() => mod.IS_LIVE);"],
    ["const mod = await import('../index.js');\nconst { IS_LIVE: live } = mod;\nshow(() => live);"],
    ["const { IS_LIVE } = require('../index.js');\nshow(() => IS_LIVE);"],
    ["import index from '../index.js';\nshow(() => index.IS_LIVE);"],
    ["import * as mod from '../index.js';\nshow(() => mod.default.IS_LIVE);"],
  ])('however the probe reads it: %s', (code) => {
    expect(notOffered({ ...base, probe: code })).toEqual(['IS_LIVE']);
  });

  it('keeps the complaint when the request names it, or the document says it is exported', () => {
    expect(notOffered({ ...base, request: 'Export IS_LIVE from index.js.' })).toEqual([]);
    expect(notOffered({ ...base, documents: '- `IS_LIVE` (exported): true in production' })).toEqual([]);
    expect(notOffered({ ...base, probe: "import server from '../index.js';\nshow(() => [server.start(), server.IS_LIVE]);", why: 'index.js does not export start or IS_LIVE.' })).toEqual([]);
  });

  it('says nothing about a complaint on what the code gives back, or on a name that is not read from a file of the project', () => {
    expect(notOffered({ ...base, why: 'IS_LIVE is false in production.' })).toEqual([]);
    expect(notOffered({ ...base, probe: "import fs from 'node:fs';\nshow(() => fs.IS_LIVE);" })).toEqual([]);
    expect(notOffered({ ...base, why: 'The CSV export is missing its header row.' })).toEqual([]);
  });
});

describe('the check', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(process.cwd(), '.tmp-offered-'));
    mocked.mockReset();
    await writeFile(path.join(root, 'server.mjs'), 'const IS_LIVE = true;\nexport default { start: () => IS_LIVE };\n');
  });
  afterEach(() => rm(root, { recursive: true, force: true }));
  const terminal = {
    run: async (command: { command: string; args: string[]; cwd: string }) => {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const ran = spawnSync(command.command, command.args, { cwd: command.cwd, encoding: 'utf8', env });
      return { status: ran.status === 0 ? 'passed' : 'failed', output: `${ran.stdout}${ran.stderr}` };
    },
  } as never;
  const run = async (request: string) => {
    mocked.mockImplementation(async (...args: unknown[]) => {
      const tool = (args[2] as ToolSpec[])[0]?.name ?? 'write';
      const give = (input: Record<string, unknown>): AssistantTurn => ({ text: '', toolCalls: [{ id: tool, name: tool, input }], stopReason: 'tool_use' });
      if (tool === 'points_to_check') return give({ points: [{ asked: 'starts live', requirement: 'It starts live.', example: 'start', expected: 'true' }] });
      if (tool === 'where_demands_are') return give({ in_comments: false, words: '' });
      if (tool === 'write') return { text: "```js\nimport { show } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nimport server from '../server.mjs';\nit('probe', async () => { await show(() => ({ live: String(server.IS_LIVE) })); });\n```", toolCalls: [], stopReason: 'end_turn' };
      if (tool === 'read_result') return give({ correct: 'true', correct_kind: 'other', found: '', verdict: 'wrong', wrong_part: '"live": "undefined"', missing_part: 'true', why: 'server.mjs does not export IS_LIVE.' });
      return give({ words: '', says: 'blames_code', left_open: false, about: '', asked: false, working: '', input_valid: true, evidence_exact: true, claim_holds: true, why: '' });
    });
    return testIndependently({ session: { id: 'openai', model: 'test', apiKey: '' }, root, request, changed: ['server.mjs'], written: new Set(['server.mjs']), projectFiles: ['server.mjs'], terminal } as never);
  };

  it('leaves the point open when nobody asked for the export, and calls it wrong when the request did', async () => {
    const left = await run('Write server.mjs with a start() that starts live.');
    expect(left.faults).toEqual([]);
    expect(left.open).toEqual(['P1']);
    expect((await run('Write server.mjs that starts live and exports IS_LIVE.')).faults).toHaveLength(1);
  }, 40_000);
});
