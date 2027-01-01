import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { listParkedToolCalls } from '../pendingToolApproval';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';

// V1-E5 point 5: a comparison has nobody to answer, so it never parks a question for the person (it would show in Needs you).
let state: string;
beforeAll(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'compare-nobody-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterAll(() => {
  rmSync(state, { recursive: true, force: true });
});

describe('V1-E5 point 5: a comparison asks nobody', () => {
  it('an approval a comparison run would need is refused at once, and nothing is parked for the person', async () => {
    const executor = new ToolExecutor();
    const ctx = { runId: 'run-compare-1', root: state, autonomy: 'auto_safe_tools', nobodyAnswers: true } as unknown as CodeAgentContext;
    const call = { id: 'call-1', name: 'run_command', input: { command: 'ls' } } as unknown as ToolCall;
    const result = await executor.parkApproval(call, ctx, 'run_command', 'It runs a command.');
    expect(result).toMatchObject({ refused: 'needs_approval', isError: true });
    expect(listParkedToolCalls('run-compare-1')).toEqual([]);
  });
});
