import type { NodeRecord, RunRecord, RunStatus } from '../code-space/runtime/workflows/workflowStore';

/**
 * A saved workflow run as the phone shows it: each step with its state, and the steps whose command waits for the person's OK.
 * Read from the run's own record, so it is still right after a restart. Plain words only; the phone draws the labels.
 */

export type PhoneStepState = 'done' | 'failed' | 'stopped' | 'skipped' | 'waiting' | 'pending';

export interface PhoneWorkflowStep {
  id: string;
  state: PhoneStepState;
  detail?: string;
}

export interface PhoneWorkflowView {
  runId: string;
  workflow: string;
  status: RunStatus;
  steps: PhoneWorkflowStep[];
}

export function phoneWorkflowView(run: RunRecord, nodes: Map<string, NodeRecord>): PhoneWorkflowView {
  const waiting = new Set((run.approvals ?? []).map((item) => item.node));
  const steps = run.steps.map((step): PhoneWorkflowStep => {
    const node = nodes.get(step.id);
    const state: PhoneStepState = waiting.has(step.id) ? 'waiting' : node ? node.state : 'pending';
    return { id: step.id, state, ...(node?.detail ? { detail: node.detail } : {}) };
  });
  return { runId: run.runId, workflow: run.workflow, status: run.status, steps };
}
