import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { withCassette } from '@/lib/agent/providers/cassette';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from '../agentRuntime';

// A Code-mode run replayed from a cassette: read src.ts, edit it, run `npm test`, complete.
// The cassette was recorded from the scripted turns below. Replay must make no network call and no live
// provider call. To re-record after an intended prompt or tool change, run this file with
// CODOPTIC_RERECORD_CASSETTE=1 and review the diff of the fixture.
const FIXTURE = path.resolve(process.cwd(), 'lib/code-space/runtime/__tests__/fixtures/code-run-check.cassette.jsonl');
const TASK = 'Set answer to 42 in src.ts and check it.';
const PROJECT = path.join(process.cwd(), '.tmp-cassette-demo');

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

const SCRIPT: AssistantTurn[] = [
  turn({ text: 'Reading src.ts.', toolCalls: [{ id: 'call_declare', name: 'declare_work', input: { kind: 'other' } }, { id: 'call_read', name: 'read_file', input: { path: 'src.ts' } }] }),
  turn({
    text: 'Changing the value.',
    toolCalls: [{ id: 'call_edit', name: 'edit_file', input: { edits: [{ path: 'src.ts', search: 'export const answer = 1;', replace: 'export const answer = 42;', reason: 'Set answer to 42.' }] } }],
  }),
  turn({ text: 'Running the check.', toolCalls: [{ id: 'call_check', name: 'run_command', input: { command: 'npm', args: ['test'], reason: 'Check answer is 42.' } }] }),
  turn({
    stopReason: 'end_turn',
    toolCalls: [{ id: 'call_done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Set answer to 42; the check passes.' } }],
  }),
];

/** Writes the project the cassette was recorded against: the same three files, every time. */
async function writeProject(): Promise<void> {
  await rm(PROJECT, { recursive: true, force: true });
  await mkdir(PROJECT, { recursive: true });
  await writeFile(path.join(PROJECT, 'src.ts'), 'export const answer = 1;\n', 'utf8');
  await writeFile(path.join(PROJECT, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { test: 'node check.js' } }, null, 2), 'utf8');
  await writeFile(
    path.join(PROJECT, 'check.js'),
    [
      "const fs = require('fs');",
      "const source = fs.readFileSync('src.ts', 'utf8');",
      "if (!source.includes('answer = 42')) { console.error('answer is not 42'); process.exit(1); }",
      "console.log('check passed');",
      '',
    ].join('\n'),
    'utf8',
  );
}

function request(content: string) {
  return {
    sessionId: 'cassette-demo',
    projectRoot: PROJECT,
    projectName: 'demo',
    messages: [{ role: 'user' as const, content }],
    mode: 'code' as const,
    model: 'test',
    providerId: 'openai' as const,
    apiKey: 'test-key',
    openTabs: [],
    toolBudget: 20,
    autonomy: 'auto_safe_tools' as const,
    attachments: [],
  };
}

/** A live transport that answers from the script, in order. */
function scriptedLive(turns: AssistantTurn[]) {
  const queue = [...turns];
  setLiveTurnForTests(async function* () {
    const next = queue.shift();
    if (!next) throw new Error('scripted turns exhausted');
    if (next.text) yield { type: 'text_delta', delta: next.text };
    yield { type: 'final', turn: next };
  });
}

afterEach(async () => {
  setLiveTurnForTests(null);
  vi.restoreAllMocks();
  await rm(PROJECT, { recursive: true, force: true });
});

describe('Code-mode run replayed from a cassette', () => {
  it.runIf(process.env.CODOPTIC_RERECORD_CASSETTE === '1')('re-records the fixture from the scripted turns', async () => {
    await writeProject();
    scriptedLive(SCRIPT);
    await rm(FIXTURE, { force: true });
    await withCassette({ record: FIXTURE }, () => new AgentRuntime().run(request(TASK), () => {}));
    setLiveTurnForTests(null);
    expect(await readFile(FIXTURE, 'utf8')).not.toBe('');
  });

  it('reads, edits, runs the check and completes, with no live call', async () => {
    await writeProject();
    let liveCalls = 0;
    setLiveTurnForTests(async function* () {
      liveCalls += 1;
      throw new Error('live provider must not be called during replay');
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('network must not be used during replay');
    });

    const events: AgentSSEEvent[] = [];
    await withCassette({ replay: FIXTURE, match: 'path' }, () =>
      new AgentRuntime().run(request(TASK), (event) => {
        events.push(event);
      }),
    );

    expect(liveCalls).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(events.filter((event) => event.type === 'agent_error')).toEqual([]);
    expect(await readFile(path.join(PROJECT, 'src.ts'), 'utf8')).toContain('answer = 42');
    expect(events.some((event) => event.type === 'file_applied' && event.filePath === 'src.ts')).toBe(true);
    const done = events.find((event) => event.type === 'agent_done');
    expect(done?.type === 'agent_done' && done.summary).toContain('Set answer to 42; the check passes.');
    expect(done?.type === 'agent_done' && done.summary).toContain('npm test');
  });

  it('fails clearly, and changes nothing, when the request no longer matches the recording', async () => {
    await writeProject();
    setLiveTurnForTests(async function* () {
      throw new Error('live provider must not be called during replay');
    });

    const events: AgentSSEEvent[] = [];
    await withCassette({ replay: FIXTURE }, () =>
      new AgentRuntime().run(request('Set answer to 43 in src.ts and check it.'), (event) => {
        events.push(event);
      }),
    );

    expect(await readFile(path.join(PROJECT, 'src.ts'), 'utf8')).toBe('export const answer = 1;\n');
    const failure = JSON.stringify(events.filter((event) => event.type === 'agent_error'));
    expect(failure).toContain('Replay turn 1');
    // Which difference is named first depends on the request: a changed tool schema is checked before the text.
    expect(failure).toMatch(/First difference: .+/);
  });
});
