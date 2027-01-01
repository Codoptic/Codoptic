import { spawnSync } from 'node:child_process';
import { readOnlyShellAvailable } from '../../sandboxRuntime';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { independentRound } from '../round';
import { findBench } from '../testBench';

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
	codopticShow(func() any { return map[string]int{"result": Add(4, 4)} })
}
`;
const BROKEN_PROBE = `package m

import "testing"

func TestCodopticIndependentP1(t *testing.T) {
	codopticShow(func() any { return map[string]int{"result": Missing(4, 4)} })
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
async function run(addGo: string, probe: string, prompt = 'Add returns the sum of two numbers', extra: Record<string, string> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'w8-go-'));
  dirs.push(root);
  process.env.CODOPTIC_STATE_DIR = path.join(root, '.state');
  await writeFile(path.join(root, 'go.mod'), 'module example.com/m\n\ngo 1.21\n');
  await mkdir(path.join(root, 'pkg'), { recursive: true });
  await writeFile(path.join(root, 'pkg', 'add.go'), addGo);
  for (const [name, text] of Object.entries(extra)) await writeFile(path.join(root, name), text);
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

const hasGo = spawnSync('go', ['version']).status === 0;

// A probe runs only in a sandbox that can turn the network off.
describe.skipIf(!hasGo || !readOnlyShellAvailable({ ...process.env, CODE_SPACE_SANDBOX: 'on' }))('the Go bench with the real go tool', () => {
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

  it('the helper is named codopticShow, so a package with its own show still works', async () => {
    const { state } = await run(ADD('a + b') + '\nfunc show() string { return "mine" }\n', PROBE);
    expect(state?.result.status).toBe('passed');
  }, 180_000);

  it("says its own tests do not build, and does not judge the code", async () => {
    const { state } = await run(ADD('a + b'), PROBE, undefined, { 'pkg/own_test.go': 'package m\n\nimport "testing"\n\nfunc TestOwn(t *testing.T) { missingThing() }\n' });
    expect(state?.result.note).toContain('not checked: Go (its tests do not build)');
    expect(state?.result.faults).toEqual([]);
  }, 180_000);

  it('says a dependency is not downloaded, and keeps the points it could not settle', async () => {
    const { state } = await run(ADD('a + b'), PROBE, undefined, { 'go.mod': 'module example.com/m\n\ngo 1.21\n\nrequire example.com/dep v1.0.0\n', 'pkg/add.go': 'package m\n\nimport "example.com/dep"\n\nfunc Add(a, b int) int { return dep.Add(a, b) }\n' });
    expect(state?.result.note).toContain('not checked: Go (a dependency is not downloaded)');
    expect(state?.result.points.map((point) => point.id)).toEqual(['P1']);
    expect(state?.result.open).toEqual(['P1']);
    expect(state?.result.faults).toEqual([]);
  }, 180_000);
});

describe.skipIf(!hasGo)('a Go check leaves only its own files in the package', () => {
  it('removes a stale marked probe or helper when a check starts, and keeps the person\'s own files', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'w8-stale-'));
    dirs.push(root);
    await mkdir(path.join(root, 'pkg'), { recursive: true });
    await writeFile(path.join(root, 'go.mod'), 'module example.com/m\n');
    await writeFile(path.join(root, 'pkg', 'add.go'), 'package m\n');
    const marked = '// codoptic-independent-probe: written by Codoptic for one check and removed after it. Safe to delete.\npackage m\n';
    await writeFile(path.join(root, 'pkg', 'codoptic_independent_P9_test.go'), marked);
    await writeFile(path.join(root, 'pkg', 'codoptic_show_test.go'), marked);
    await writeFile(path.join(root, 'pkg', 'codoptic_independent_mine_test.go'), 'package m\n');
    await findBench(root, { projectFiles: [], changed: ['pkg/add.go'], written: new Set(), validation: undefined });
    expect(await readdir(path.join(root, 'pkg'))).toEqual(expect.arrayContaining(['add.go', 'codoptic_independent_mine_test.go']));
    expect(await readdir(path.join(root, 'pkg'))).not.toEqual(expect.arrayContaining(['codoptic_independent_P9_test.go', 'codoptic_show_test.go']));
  });
});
