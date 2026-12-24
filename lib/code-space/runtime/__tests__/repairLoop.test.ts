import { describe, expect, it, vi } from 'vitest';
import { RepairLoop, type RepairRunParams } from '../repairLoop';
import type { ValidationRunResult } from '../validationRunner';

function failing(command = 'npm run test'): ValidationRunResult {
  return { kind: 'test', command, status: 'failed', output: 'boom', durationMs: 1 };
}

function passing(command = 'npm run test'): ValidationRunResult {
  return { kind: 'test', command, status: 'passed', output: 'ok', durationMs: 1 };
}

/** A ctx whose ledger changes on each repair turn, as an edit would; `contents` gives the file after each turn. */
function editingCtx(contents: string[]) {
  const ledger = new Map([['a.js', { beforeContent: '', afterContent: 'v0', deleted: false, existedBefore: true }]]);
  let turn = 0;
  const continueWith = vi.fn(async () => {
    const next = contents[turn++];
    if (next !== undefined) ledger.set('a.js', { beforeContent: '', afterContent: next, deleted: false, existedBefore: true });
  });
  return { ctx: { artifacts: new Map(), ledger } as never, loop: { continueWith } as never, continueWith };
}

function failingWith(output: string): ValidationRunResult {
  return { kind: 'test', command: 'npm run test', status: 'failed', output, durationMs: 1 };
}

function makeParams(overrides: Partial<RepairRunParams>): RepairRunParams {
  const budget = { turnsExhausted: () => false, mutationBudgetExhausted: () => false };
  return {
    loop: { continueWith: vi.fn(async () => {}) } as never,
    ctx: { artifacts: new Map() } as never,
    loopOptions: { signal: undefined, budget } as never,
    initialResults: [failing()],
    runValidation: vi.fn(async () => [passing()]),
    emit: vi.fn(),
    emitRuntime: vi.fn(async () => {}),
    runId: 'run-1',
    ...overrides,
  };
}

describe('RepairLoop', () => {
  it('shouldRepair is true only when a result failed', () => {
    const loop = new RepairLoop();
    expect(loop.shouldRepair([failing()])).toBe(true);
    expect(loop.shouldRepair([passing()])).toBe(false);
    expect(loop.shouldRepair([])).toBe(false);
  });

  it('feeds failures back into the live loop and re-validates until green', async () => {
    const loop = new RepairLoop(3);
    const edits = editingCtx(['v1']);
    const params = makeParams({ ...edits, runValidation: vi.fn(async () => [passing()]) });

    const result = await loop.run(params);

    expect(edits.continueWith).toHaveBeenCalledTimes(1);
    expect(params.runValidation).toHaveBeenCalledTimes(1);
    expect(result.attempts).toBe(1);
    expect(result.repaired).toBe(true);
    expect(result.stopReason).toBeUndefined();
  });

  it('keeps repairing past two attempts while each attempt changes the code', async () => {
    const edits = editingCtx(['v1', 'v2', 'v3', 'v4']);
    const outputs = [failingWith('not ok 1 - counts\n  actual: 3\n  expected: 2'), failingWith('not ok 1 - counts\n  actual: 3\n  expected: 2'), failingWith('not ok 1 - counts\n  actual: 1\n  expected: 2')];
    let call = 0;
    const params = makeParams({ ...edits, initialResults: [outputs[0]!], maxAttempts: 6, repeatedFailureLimit: 3, runValidation: vi.fn(async () => (call < outputs.length - 1 ? [outputs[++call]!] : (call++, [passing()]))) });

    const result = await new RepairLoop().run(params);

    expect(result.repaired).toBe(true);
    expect(result.attempts).toBe(3);
  });

  it('asks once more after an attempt that changes no file (re-bench cmp2: one 91-character reply ended a repair with 22 minutes left)', async () => {
    const edits = editingCtx([undefined as never, 'v1']);
    const params = makeParams({ ...edits, maxAttempts: 6, runValidation: vi.fn(async () => [passing()]) });

    const result = await new RepairLoop().run(params);

    expect(result.repaired).toBe(true);
    expect(result.attempts).toBe(2);
    expect((edits.continueWith.mock.calls[1] as unknown[])[0]).toMatch(/changed no file/);
  });

  it('stops after two attempts in a row that change no file', async () => {
    const edits = editingCtx([]);
    const params = makeParams({ ...edits, maxAttempts: 6, runValidation: vi.fn(async () => [failing()]) });

    const result = await new RepairLoop().run(params);

    expect(result.attempts).toBe(2);
    expect(result.stopReason).toBe('no-change');
    expect(params.runValidation).not.toHaveBeenCalled();
  });

  it('stops when an attempt brings the code back to an earlier state', async () => {
    const edits = editingCtx(['v1', 'v0']);
    let n = 0;
    const params = makeParams({ ...edits, maxAttempts: 6, runValidation: vi.fn(async () => [failingWith(`not ok 1 - x\n  actual: ${++n}`)]) });

    const result = await new RepairLoop().run(params);

    expect(result.attempts).toBe(2);
    expect(result.stopReason).toBe('returned-to-earlier-code');
  });

  it('stops when the same failure, values included, repeats', async () => {
    const edits = editingCtx(['v1', 'v2', 'v3', 'v4']);
    const params = makeParams({ ...edits, maxAttempts: 6, repeatedFailureLimit: 3, initialResults: [failingWith('not ok 1 - x\n  actual: 3 (1.2ms)')], runValidation: vi.fn(async () => [failingWith('not ok 1 - x\n  actual: 3 (4.7ms)')]) });

    const result = await new RepairLoop().run(params);

    expect(result.attempts).toBe(2);
    expect(result.stopReason).toBe('repeated-failure');
  });

  it('stops at the attempt ceiling when still failing', async () => {
    const edits = editingCtx(['v1', 'v2', 'v3']);
    let n = 0;
    const params = makeParams({ ...edits, maxAttempts: 2, runValidation: vi.fn(async () => [failingWith(`not ok 1 - x\n  actual: ${++n}`)]) });

    const result = await new RepairLoop().run(params);

    expect(edits.continueWith).toHaveBeenCalledTimes(2);
    expect(result.attempts).toBe(2);
    expect(result.repaired).toBe(false);
    expect(result.stopReason).toBe('attempt-ceiling');
  });

  it('gives a reviewer note to the first attempt only', async () => {
    const edits = editingCtx(['v1', 'v2']);
    let n = 0;
    const params = makeParams({ ...edits, maxAttempts: 2, reviewerNote: 'countSentences splits U.S.', runValidation: vi.fn(async () => [failingWith(`not ok 1 - x\n  actual: ${++n}`)]) });

    await new RepairLoop().run(params);

    const calls = edits.continueWith.mock.calls as unknown as [string][];
    expect(calls[0]![0]).toContain('countSentences splits U.S.');
    expect(calls[1]![0]).not.toContain('countSentences splits U.S.');
  });

  it('stops when the model completes with success: false and changes nothing: the failure is not its to fix', async () => {
    const edits = editingCtx(['v1']);
    const continueWith = vi.fn(async () => ({ completed: true, success: false }));
    const params = makeParams({ ...edits, loop: { continueWith } as never, maxAttempts: 3, initialResults: [failingWith('Error: DATABASE_URL is not configured')] });

    const result = await new RepairLoop().run(params);

    expect(continueWith).toHaveBeenCalledTimes(1);
    expect(result.stopReason).toBe('declined');
    expect((continueWith.mock.calls[0] as unknown[])[0]).toMatch(/success: false/);
  });
});
