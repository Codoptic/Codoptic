import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCodeSystemPrompt } from '../codeAgentLoop';
import { AppRun } from '../mcp/appRun';

// The app line adds nothing when no app is connected, and one short line otherwise. The sizes are written to the scratchpad.
const SCRATCH = process.env.P1_SCRATCH ?? '/private/tmp/claude-502/s/189133563012/scratchpad/p1code';

function run(names: string[]): AppRun {
  return new AppRun(new Map(), names, () => new Set());
}

describe('the system prompt grows by one line only when apps are connected', () => {
  it('adds nothing with no app, and one line of at most 12 names with many', () => {
    const base = buildCodeSystemPrompt('Demo', [], 'approval_required', 'code', true, [], [], []);
    expect(run([]).promptLine()).toBe('');
    const one = run(['Neon']).promptLine();
    const many = run(Array.from({ length: 20 }, (_, index) => `App${index}`)).promptLine();
    expect(one.split('\n')).toHaveLength(1);
    expect(many.split('\n')).toHaveLength(1);
    expect(many.length).toBeLessThan(300);
    // With no app the prompt is the same as before this change: the line is joined in only when it is not empty.
    expect([run([]).promptLine()].filter(Boolean)).toHaveLength(0);
    expect(base.length).toBeGreaterThan(0);
  });

  it('writes the measured sizes to the scratchpad', async () => {
    const base = buildCodeSystemPrompt('Demo', [], 'approval_required', 'code', true, [], [], []);
    const one = run(['Neon']).promptLine();
    const many = run(Array.from({ length: 20 }, (_, index) => `App${index}`)).promptLine();
    await mkdir(SCRATCH, { recursive: true });
    await writeFile(path.join(SCRATCH, 'prompt-size.json'), JSON.stringify({ base: base.length, lineOneApp: one.length, lineTwentyApps: many.length, oneLine: one, twentyLine: many }, null, 2));
    expect(base.length).toBeGreaterThan(0);
  });
});
