import type { ContextGraphResult } from './contextGraphEngine';
import type { TerminalCommand } from './terminalPolicy';
import type { SubagentResult, SubagentRole, SubagentSpawnRequest } from './subagentRunner';
import { AgentOrchestrator, type WorkGraph } from './agentOrchestrator';

export interface DelegationTask {
  id: string;
  role: SubagentRole;
  task: string;
  readOnly: boolean;
  reason: string;
}

export interface DelegationPlan {
  required: boolean;
  reasons: string[];
  tasks: DelegationTask[];
  workGraph?: WorkGraph;
}

export interface DelegationReport {
  plan: DelegationPlan;
  results: SubagentResult[];
  reconciled: boolean;
}

export class DelegationPlanner {
  plan(input: {
    runId?: string;
    prompt: string;
    context: ContextGraphResult;
    validationCommands: TerminalCommand[];
    mode: 'ask' | 'plan' | 'code';
  }): DelegationPlan {
    const graph = new AgentOrchestrator().buildWorkGraph({
      runId: input.runId ?? 'auto',
      prompt: input.prompt,
      context: input.context,
      validationCommands: input.validationCommands,
      mode: input.mode,
    });
    return { required: false, reasons: [], tasks: [], workGraph: graph };
  }
}

export function formatDelegationReport(report?: DelegationReport): string {
  if (!report || !report.plan.required) return 'Automatic delegation: not required for this run.';
  const results = report.results.length
    ? report.results.map((result) => `- ${result.role}: ${result.success ? 'completed' : 'failed'} — ${result.summary}`).join('\n')
    : '- No subagent results were produced.';
  return [
    `Automatic delegation ran ${report.results.length}/${report.plan.tasks.length} subagent(s).`,
    `Reasons: ${report.plan.reasons.join('; ')}.`,
    'Subagent findings for parent reconciliation:',
    results,
    report.reconciled ? 'Parent reconciliation: complete.' : 'Parent reconciliation: pending.',
  ].join('\n');
}

export function toSubagentRequest(task: DelegationTask): SubagentSpawnRequest {
  return {
    role: task.role,
    task: task.task,
    readOnly: task.readOnly,
  };
}
