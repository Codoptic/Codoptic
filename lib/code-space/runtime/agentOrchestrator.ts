import type { ContextGraphResult } from './contextGraphEngine';
import type { TerminalCommand } from './terminalPolicy';
import type { SubagentResult, SubagentRole } from './subagentRunner';

export interface WorkPackage {
  id: string;
  role: SubagentRole;
  title: string;
  task: string;
  readOnly: boolean;
  dependencies: string[];
  /** Required when dependencies are empty so the scheduler can start the package. */
  independent?: boolean;
  depth: number;
  reason: string;
}

export interface WorkGraph {
  runId: string;
  packages: WorkPackage[];
  createdAt: number;
}

export interface ReconciliationReport {
  graph: WorkGraph;
  results: SubagentResult[];
  reconciled: boolean;
  continuationNeeded: boolean;
  continuationReason?: string;
}

export class AgentOrchestrator {
  buildWorkGraph(input: {
    runId: string;
    prompt: string;
    context: ContextGraphResult;
    validationCommands: TerminalCommand[];
    mode: 'ask' | 'plan' | 'code';
  }): WorkGraph {
    // Automatic heuristic spawn is off. The parent may spawn_subagent or propose_work_graph.
    return { runId: input.runId, packages: [], createdAt: Date.now() };
  }

  reconcile(graph: WorkGraph, results: SubagentResult[]): ReconciliationReport {
    const completedIds = new Set(results.map((_, index) => graph.packages[index]?.id).filter((id): id is string => Boolean(id)));
    const missing = graph.packages.filter((pkg) => !completedIds.has(pkg.id));
    const failed = results.filter((result) => !result.success);
    const continuationNeeded = missing.length > 0;
    return {
      graph,
      results,
      reconciled: missing.length === 0,
      continuationNeeded,
      continuationReason: continuationNeeded ? `${missing.length} work package(s) remain queued for continuation.` : failed.length ? `${failed.length} subagent(s) reported failure.` : undefined,
    };
  }
}
