import { describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { createImplementationContract } from '../implementationContract';
import { WorkTracker } from '../workTracker';
import { markRequirement } from '../tools/workTools';
import type { CodeAgentContext, ToolExecutionResult } from '../tools/context';

const PLAN = '## Acceptance\n- The parser accepts empty input.\n- The suite is green.';
const shown = (command: string, exitCode = 0): ToolExecutionResult => ({ content: `Exit code ${exitCode}`, command, exitCode, isError: exitCode !== 0 });

async function marking(evidence: unknown, answer: (command: string) => ToolExecutionResult, before?: (work: WorkTracker) => void) {
  const work = await WorkTracker.open(null, 's', createImplementationContract('Fix the parser', PLAN));
  before?.(work);
  const run = vi.fn(async (call: ToolCall) => answer(String(call.input.command)));
  const result = await markRequirement({} as never, { id: 'c', name: 'mark_requirement', input: { id: 'R1, R2', status: 'met', evidence } }, { work, emit: async () => undefined } as unknown as CodeAgentContext, run);
  return { result, run, work };
}
const edited = (work: WorkTracker) => work.observe('edit_file', { edits: [{ path: 'src/parser.ts' }] }, { content: 'ok' }, ['src/parser.ts']);

describe('marking a requirement runs the check it cites', () => {
  it('when that has not run since the last edit, once for several requirements', async () => {
    const { result, run, work } = await marking([{ command: 'npm test' }], shown, edited);
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/Ran it now:[\s\S]*R1 marked met[\s\S]*R2 marked met/);
    expect(run).toHaveBeenCalledTimes(1);
    expect(work.contract.requirements.map((item) => item.status)).toEqual(['met', 'met']);
  });

  it('and is refused when that check fails, or was not allowed to run', async () => {
    const failed = await marking([{ command: 'npm test' }], (command) => shown(command, 1), edited);
    expect(failed.result.content).toMatch(/exited 1, not 0/);
    const denied = await marking([{ command: 'npm test' }], () => ({ content: 'Declined.', isError: true }), edited);
    expect(denied.result.isError).toBe(true);
    expect(denied.work.contract.requirements[0]!.status).toBe('open');
  });

  it('marks several requirements from one list of ids, with one run of the check', async () => {
    const work = await WorkTracker.open(null, 's', createImplementationContract('Fix the parser', PLAN));
    edited(work);
    const run = vi.fn(async (call: ToolCall) => shown(String(call.input.command)));
    const input = { ids: ['R1', 'R2'], status: 'met', evidence: [{ command: 'npm test' }] };
    const result = await markRequirement({} as never, { id: 'c', name: 'mark_requirement', input } as ToolCall, { work, emit: async () => undefined } as unknown as CodeAgentContext, run);
    expect(result.isError).toBeFalsy();
    expect(run).toHaveBeenCalledTimes(1);
    expect(work.contract.requirements.map((item) => item.status)).toEqual(['met', 'met']);
  });

  it('but not one that has passed since, or that failed since: that is known', async () => {
    const passed = await marking([{ command: 'npm test' }], shown, (work) => { edited(work); work.observe('run_command', { command: 'npm test' }, shown('npm test'), []); });
    expect(passed.run).not.toHaveBeenCalled();
    expect(passed.result.isError).toBeFalsy();
    const broken = await marking([{ command: 'npm test' }], shown, (work) => { edited(work); work.observe('run_command', { command: 'npm test' }, shown('npm test', 1), []); });
    expect(broken.run).not.toHaveBeenCalled();
    expect(broken.result.isError).toBe(true);
  });
});
