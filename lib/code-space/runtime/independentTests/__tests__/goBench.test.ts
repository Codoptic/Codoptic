import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { independentRound } from '../round';

// The Go bench with the real go tool, in a throwaway copy of a small module. A scripted model writes the probe and judges what the
// probe showed, so the run tests the plumbing: a right change passes, a wrong one is a fault, a probe that does not compile is not a fault.

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const call = (name: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id: name, name, input }] });

const ADD = (body: string) => `package m\n\nfunc Add(a, b int) int { return ${body} }\n`;
const PROBE = `package m

import "testing"

func TestCodopticIndependentP1(t *testing.T) {
	show(func() any { return map[string]int{"result": Add(4, 4)} })
}
`;
const BROKEN_PROBE = `package m

import "testing"

func TestCodopticIndependentP1(t *testing.T) {
	show(func() any { return map[string]int{"result": Missing(4, 4)} })
}
`;

let dirs: string[] = [];
let savedState: string | undefined;
let savedSandbox: string | undefined;
beforeEach(() => {
  mocked.mockReset();
  savedState = process.env.CODOPTIC_STATE_DIR;
  savedSandbox = process.env.CODE_SPACE_SANDBOX;
  // The sandbox is off under the test runner by default, and a probe is refused without it: the product runs with it on.
  process.env.CODE_SPACE_SANDBOX = 'on';
});
afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  if (savedSandbox === undefined) delete process.env.CODE_SPACE_SANDBOX;
  else process.env.CODE_SPACE_SANDBOX = savedSandbox;
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  dirs = [];
});

/** A copy of a small module with `add` as its code, and the change recorded as the run would have it. */
async function run(addGo: string, probe: string, prompt = 'Add returns the sum of two numbers') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'w8-go-'));
  dirs.push(root);
  process.env.CODOPTIC_STATE_DIR = path.join(root, '.state');
  await writeFile(path.join(root, 'go.mod'), 'module example.com/m\n\ngo 1.21\n');
  await mkdir(path.join(root, 'pkg'), { recursive: true });
  await writeFile(path.join(root, 'pkg', 'add.go'), addGo);
  const saw: string[] = [];
  mocked.mockImplementation(async (...args: unknown[]) => {
    const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
    const tool = (args[2] as ToolSpec[])[0]?.name ?? 'write';
    if (tool === 'points_to_check') return call(tool, { points: [{ asked: prompt, requirement: 'Add returns the sum of its two numbers.', example: '4 and 4', expected: '8' }] });
    if (tool === 'where_demands_are') return call(tool, { in_comments: false, words: '' });
    if (tool === 'write') return turn({ text: '```go\n' + probe + '\n```', stopReason: 'end_turn' });
    if (tool === 'asked_to_change') return call(tool, { about: '', asked: false, words: '' });
    // The shown result is the only place the probe's "result" key appears: the code itself does not contain it.
    const shown = /"result": (\d+)/.exec(content)?.[1];
    saw.push(shown ?? 'none');
    const right = shown === '8';
    if (tool === 'read_result') return call(tool, { correct: '8', correct_kind: 'number', found: shown ?? '', verdict: right ? 'right' : 'wrong', wrong_part: right ? '' : '"result": ' + shown, missing_part: '', why: '4 and 4 make 8.' });
    return call(tool, { working: '', input_valid: true, evidence_exact: true, claim_holds: right, why: '' });
  });
  const ledger = new Map([['pkg/add.go', { afterContent: addGo, beforeContent: '', existedBefore: true, deleted: false }]]);
  const state = await independentRound({ ledger, root, autonomy: 'auto', personSaid: [], agreedPoints: [], emit: () => undefined, emitRuntime: async () => undefined, runId: 'go-run' } as never, { session: {} as never, prompt });
  return { state, saw };
}

describe('the Go bench with the real go tool', () => {
  it('passes a right change, with the probe run by go test', async () => {
    const { state, saw } = await run(ADD('a + b'), PROBE);
    expect(saw).toContain('8');
    expect(state?.result.status).toBe('passed');
    expect(state?.result.faults).toEqual([]);
  }, 180_000);

  it('reports a wrong change as a fault', async () => {
    const { state } = await run(ADD('a - b'), PROBE);
    expect(state?.result.status).toBe('failed');
    expect(state?.result.faults.length).toBeGreaterThan(0);
  }, 180_000);

  it('says nothing about the code when the probe does not compile', async () => {
    const { state } = await run(ADD('a + b'), BROKEN_PROBE);
    expect(state?.result.faults).toEqual([]);
    expect(state?.result.status).not.toBe('failed');
  }, 180_000);
});
