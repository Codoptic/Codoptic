import { afterEach, describe, expect, it, vi } from 'vitest';
import { filterFor, modelCopy } from '../rtk';

const listed = Array.from({ length: 60 }, (_, index) => ` ✓ tests/a.test.ts > passes number ${index} 1ms`).join('\n');
const closing = ' Test Files  1 passed (1)\n      Tests  60 passed | 2 skipped (62)\n   Duration  327ms';
const result = (line: string, body = `${listed}\n\n${closing}`) => `Exit code 0 · 1.2s\n$ ${line}\n${body}`;
const condense = vi.fn(async () => 'PASS (60) FAIL (0)');
afterEach(() => {
  condense.mockClear();
  vi.unstubAllEnvs();
});

describe('what the model reads of a long test run', () => {
  it('is short when every test passed, with the runner\'s own summary and the way to the rest', async () => {
    const line = 'cd app && npx vitest run 2>&1';
    const copy = await modelCopy({ line, content: result(line), artifactId: 'art1' }, condense);
    expect(copy).toContain(`Exit code 0 · 1.2s\n$ ${line}\nPASS (60) FAIL (0)`);
    expect(copy).toContain('2 skipped');
    expect(copy).toContain('read_artifact id=art1');
    expect(copy).not.toContain('passes number 3 ');
  });

  it('is all of it when a test failed or printed something, or when the command did more than test', () => {
    expect(filterFor('npx vitest run', result('npx vitest run'))).toBe('vitest');
    expect(filterFor('npx vitest run', result('npx vitest run', `${listed}\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 60 passed (61)`))).toBeNull();
    expect(filterFor('npx vitest run', result('npx vitest run', `stdout | tests/a.test.ts > probe\nbar 8 is 4 beats\n${listed}\n${closing}`))).toBeNull();
    for (const line of ['npx vitest run && cat notes.txt', 'npx vitest run; git log', 'npx vitest run | grep pass', 'cat run.log', 'npx vitest run\ncat a', 'npx vitest run $(cat a)']) expect(filterFor(line, result(line)), line).toBeNull();
    expect(filterFor('npm test', 'short')).toBeNull();
    // A tail can start in the middle of what a test printed, so the header that names it is gone.
    const tail = 'npx vitest run 2>&1 | tail -60';
    expect(filterFor(tail, result(tail))).toBe('vitest');
    expect(filterFor(tail, result(tail, `bar 8 is 4 beats\n${listed}\n${closing}`))).toBeNull();
    expect(filterFor(tail, result(tail, `${listed}\n(node:1) Warning: a listener leaked\n${closing}\n\n\n\n\n\n\n\n\n\nend`))).toBeNull();
  });

  it('is all of it when rtk is absent, says nothing, is switched off, or the call failed', async () => {
    const line = 'npm test';
    const input = { line, content: result(line), artifactId: 'a' };
    expect(await modelCopy(input, async () => null)).toBe(input.content);
    expect(await modelCopy(input, async () => '  ')).toBe(input.content);
    expect(await modelCopy({ ...input, isError: true }, condense)).toBe(input.content);
    expect(await modelCopy({ line, content: input.content }, condense)).toBe(input.content);
    vi.stubEnv('CODOPTIC_RTK', 'off');
    expect(await modelCopy(input, condense)).toBe(input.content);
    expect(condense).not.toHaveBeenCalled();
  });
});
