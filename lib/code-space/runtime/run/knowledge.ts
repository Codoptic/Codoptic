import { type AgentEventType } from '../events';
import {
  knowledgeGraphMetadata,
  buildKnowledgeGraph,
  KNOWLEDGE_GRAPH_DIR,
  type KnowledgeGraphMetadata,
} from '../knowledgeGraph';
import { AgentRuntimeEmit } from './schemas';
import type { RuntimeHost } from './host';

/**
 * Build the project knowledge graph on the first run (cached and reused thereafter), then
 * emit a `knowledge_graph_ready` event so the UI can surface the "Knowledge graph" link + modal.
 * The build uses the offline AST/regex pipeline; failures are non-fatal to the agent run.
 */
export async function ensureKnowledgeGraph(
  host: RuntimeHost,
  root: string,
  projectId: string,
  emit: AgentRuntimeEmit,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
): Promise<void> {
  try {
    let metadata: KnowledgeGraphMetadata | null = await knowledgeGraphMetadata(root);
    if (!metadata || metadata.stale) {
      await emitRuntime('knowledge_graph.building', { root, stale: Boolean(metadata?.stale) });
      metadata = await buildKnowledgeGraph(root, { maxFiles: 4000, timeoutMs: 90_000 });
    }
    const viewUrl = `/api/code-space/knowledge-graph/view?root=${encodeURIComponent(root)}`;
    emit({
      type: 'knowledge_graph_ready',
      projectId,
      nodeCount: metadata.nodeCount,
      edgeCount: metadata.edgeCount,
      viewUrl,
      reportPath: `${KNOWLEDGE_GRAPH_DIR}/GRAPH_REPORT.md`,
      createdAt: metadata.generatedAt,
    });
    await emitRuntime('knowledge_graph.ready', {
      nodeCount: metadata.nodeCount,
      edgeCount: metadata.edgeCount,
      communityCount: metadata.communityCount,
      viewUrl,
    });
  } catch (error) {
    await emitRuntime('knowledge_graph.failed', {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
