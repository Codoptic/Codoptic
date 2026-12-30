import { describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { createImplementationContract } from '../implementationContract';
import { rerunDeclaredReproduction } from '../reproductionRerun';
import { WorkTracker } from '../workTracker';
import type { ToolExecutionResult } from '../tools/context';

const BUG = 'Fix the crash';
const REPRO = 'node check.js';

async function bugFix(declared = true) {
  const work = await WorkTracker.open(null, `s-${Math.random()}`, createImplementationContract(BUG));
  work.declare({ kind: 'bug_fix', ...(declared ? { reproduce: REPRO } : { notReproducedBecause: 'no command' }) });
  work.observe('run_command', { command: REPRO }, { content: 'boom', isError: true, command: REPRO, exitCode: 1 }, []);
  work.observe('edit_file', { edits: [{ path: 'src/crash.ts' }] }, { content: 'ok' }, ['src/crash.ts']);
  return work;
}
const shown = (exitCode: number): ToolExecutionResult => ({ content: `Exit code ${exitCode}`, command: REPRO, exitCode, isError: exitCode !== 0 });

describe('the declared reproduction is run again by the harness after the last edit', () => {
  it('runs it once, records the result, and the gap closes when it exits 0', async () => {
    const work = await bugFix();
    expect(work.completionHold(true)).toMatch(/has to exit 0 after the last edit/);
    const run = vi.fn(async (_call: ToolCall) => shown(0));
    const note = await rerunDeclaredReproduction(work, 'c1', run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({ name: 'run_command', input: { command: REPRO } });
    expect(note).toMatch(/Ran the declared reproduction after your last edit[\s\S]*Exit code 0/);
    expect(work.completionHold(true)).toBeNull();
  });

  it('gives the agent the result when it still fails, so it need not ask for it', async () => {
    const work = await bugFix();
    const note = await rerunDeclaredReproduction(work, 'c2', async () => shown(1));
    expect(note).toMatch(/Exit code 1/);
    expect(work.completionHold(true)).toMatch(/has to exit 0/);
  });

  it('does nothing when no edit came after the last run, or no reproduction was declared', async () => {
    const work = await bugFix();
    work.observe('run_command', { command: REPRO }, shown(0), []);
    const run = vi.fn(async () => shown(0));
    expect(await rerunDeclaredReproduction(work, 'c3', run)).toBe('');
    expect(run).not.toHaveBeenCalled();
    const none = await bugFix(false);
    expect(await rerunDeclaredReproduction(none, 'c4', run)).toBe('');
    expect(run).not.toHaveBeenCalled();
  });

  it('does not count a run that was not allowed, and says so', async () => {
    const work = await bugFix();
    const note = await rerunDeclaredReproduction(work, 'c5', async () => ({ content: 'Not run: this would need the person\'s approval.', isError: true, refused: 'needs_approval' }));
    expect(note).toMatch(/could not be run here/);
    expect(work.completionHold(true)).toMatch(/has to exit 0/);
  });
});
