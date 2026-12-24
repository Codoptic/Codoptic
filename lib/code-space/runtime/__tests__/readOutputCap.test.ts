import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { readOutputCap } from '../tools/readTools';

// Re-bench cmp6-end: a fixed 48,000-character cap made every reader of a 139,000-character spec take three turns over it.
describe('one read_file, sized to the model', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(process.cwd(), '.tmp-readcap-'));
    await writeFile(path.join(dir, 'SPEC.md'), Array.from({ length: 1400 }, (_, i) => `rule ${i} ${'x'.repeat(90)}`).join('\n'));
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const read = async (cap?: number) => {
    const ctx = {
      root: dir, runId: 'r', projectId: 'p', sessionId: 's', readOutputCap: cap,
      emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedLedger: new Map(), readFiles: new Set(), registry: createDefaultToolRegistry(),
    } as unknown as CodeAgentContext;
    return (await new ToolExecutor(ctx.registry).execute({ id: 'a', name: 'read_file', input: { path: 'SPEC.md' } }, ctx)).content;
  };

  it('returns a 139,000-character file whole on a large window, and pages it on a small one', async () => {
    expect(await read(readOutputCap(800_000))).toContain('(lines 1-1400 of 1400)');
    expect(await read(readOutputCap(128_000))).toContain('continue with startLine=');
    expect(await read()).toContain('continue with startLine=');
  });

  it('stays between 48,000 and 160,000 characters', () => {
    expect(readOutputCap(8_000)).toBe(48_000);
    expect(readOutputCap(256_000)).toBe(97_280);
    expect(readOutputCap(1_000_000)).toBe(160_000);
  });

  // QA pass 8: 24 reads of 160,000 characters in one turn were cut again by the loop, and read a second time.
  it('shares one large allowance between the reads of a turn, never below the old cap for each', () => {
    expect(readOutputCap(800_000, 2)).toBe(80_000);
    expect(readOutputCap(800_000, 24)).toBe(48_000);
    expect(readOutputCap(32_768)).toBe(48_000);
  });
});
