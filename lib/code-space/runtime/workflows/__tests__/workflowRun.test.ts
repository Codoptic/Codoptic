// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentEventType } from '../../events';
import { runWorkflowForChat } from '../workflowRun';
import { parseWorkflow } from '../workflowFormat';
import { BUILTIN_WORKFLOWS } from '../builtinWorkflows';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codoptic-wf-run-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function call() {
  const wf = parseWorkflow(BUILTIN_WORKFLOWS['research-question']!);
  if (!wf.ok) throw new Error('fixture');
  return { workflow: { name: 'research-question', description: '', path: '', origin: 'builtin' as const, text: '', workflow: wf.workflow }, inputs: { question: 'q' } };
}

describe('how a workflow run ends', () => {
  it('ends a failed run as failed, never as completed', async () => {
    const events: Array<{ type: AgentEventType; payload: unknown }> = [];
    const agentDone: unknown[] = [];
    await runWorkflowForChat(call() as never, {
      projectRoot: root,
      runsDir: path.join(root, 'runs'),
      spawn: async (request) => ({ role: request.role, success: false, summary: 'Failed: the model returned an error', toolCalls: 0 }),
      emitRuntime: async (type, payload) => {
        events.push({ type, payload });
      },
      emit: (event) => {
        agentDone.push(event);
      },
      sleep: async () => {},
    });
    const types = events.map((event) => event.type);
    expect(types).not.toContain('run.completed');
    expect(types).toContain('run.failed');
    expect(agentDone).toEqual([expect.objectContaining({ type: 'agent_done', filesChanged: [] })]);
  });
});
