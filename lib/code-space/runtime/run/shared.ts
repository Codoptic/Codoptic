import { type AgentEventType } from '../events';
import { resolveProviderEndpoint, resolveProviderApiKey, isLoopbackUrl } from '@/lib/agent/providers/credentials';
import { prepareLocalModel } from '@/lib/local-models/prepare';
import { checkOutboundModelTarget } from '@/lib/security/outboundUrl';
import { loadWorkspaceEnv, POOL_PREFIXES, collectPoolKeys } from '@/lib/agent/providers/keyPool';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { unifiedDiff } from '@/lib/code-space/lineDiff';
import { GitManager } from '../gitManager';
import { createHash } from 'node:crypto';
import { AgentRuntimeEmit, AgentRuntimeRequest, DiffLedgerEntry } from './schemas';
import type { CodeAgentContext } from '../tools/context';
import { noteShownText, unshownRemainder, wasAlreadyShown } from '../streamedText';
import { missionLimitsFromEnv } from '../missionStore';
import { isFreeOfCharge } from '../spendMeter';

export async function emitTool<T>(
  emit: AgentRuntimeEmit,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
  tool: string,
  input: unknown,
  run: () => Promise<T>,
): Promise<T> {
  const toolCallId = `tool:${Date.now()}:${tool}:${Math.random().toString(36).slice(2, 6)}`;
  const startedAt = Date.now();
  emit({ type: 'tool_start', toolCallId, tool, input });
  await emitRuntime('tool.started', { tool, input });
  try {
    const output = await run();
    emit({ type: 'tool_result', toolCallId, tool, output, durationMs: Date.now() - startedAt });
    await emitRuntime('tool.completed', { tool, output });
    return output;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emit({
      type: 'tool_result',
      toolCallId,
      tool,
      output: null,
      durationMs: Date.now() - startedAt,
      error: message,
    });
    await emitRuntime('tool.failed', { tool, message });
    throw error;
  }
}

export async function streamAnswer(
  answer: string,
  emit: AgentRuntimeEmit,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
) {
  // Skip re-printing words the model already streamed as its last turn; agent_done still carries them.
  // Print only the sentences it did not say (files changed, validation), as Claude Code would.
  const remainder = wasAlreadyShown(emit, answer) ? '' : unshownRemainder(emit, answer);
  if (remainder) {
    let first = true;
    for (const chunk of chunkText(remainder)) {
      emit({ type: 'text_delta', delta: chunk, newMessage: first || undefined });
      first = false;
      await emitRuntime('message.assistant.delta', { text: chunk });
    }
  }
  noteShownText(emit, answer);
  await emitRuntime('message.assistant.completed', { content: answer });
}

export async function resolveProviderCredentials(
  root: string,
  request: Pick<AgentRuntimeRequest, 'providerId' | 'apiKey' | 'endpoint'> & Partial<Pick<AgentRuntimeRequest, 'model' | 'localContextWindow'>>,
): Promise<{ apiKey: string; endpoint?: string }> {
  // Root Cause vs Logic: OPENAI_BASE_URL used to leak into every provider, sending FreeRouter or
  // NIM traffic to the OpenAI endpoint. Only an explicit request endpoint overrides a provider.
  const providerId = request.providerId ?? 'freerouter';
  const endpointCheck = resolveProviderEndpoint(providerId, request.endpoint, request.apiKey);
  if (!endpointCheck.ok) throw new Error(endpointCheck.error);
  const endpoint = endpointCheck.endpoint;
  // A typed or configured name is also checked for where it leads, before any key is sent there.
  if (endpoint) {
    const target = await checkOutboundModelTarget(endpoint);
    if (!target.ok) throw new Error(target.error);
  }
  // The loop sizes its first prompt by the model's window, so a local server is asked for it before the run starts.
  if (providerId === 'local' && request.model) {
    await prepareLocalModel({ baseUrl: endpoint, model: request.model, apiKey: request.apiKey || undefined, contextWindow: request.localContextWindow }).catch(() => undefined);
  }
  if (request.apiKey) return { apiKey: request.apiKey, endpoint };
  const fromApp = resolveProviderApiKey(providerId);
  if (fromApp) return { apiKey: fromApp, endpoint };
  // Last resort: keys stored in the edited workspace's own .env files. A workspace's local key is for this computer's
  // server, never for another machine the request names.
  if (providerId === 'local' && endpoint && !isLoopbackUrl(endpoint)) return { apiKey: '', endpoint };
  const workspaceEnv = await loadWorkspaceEnv(root);
  const prefixes =
    POOL_PREFIXES[providerId === 'local' ? 'local' : (providerId as keyof typeof POOL_PREFIXES)] ??
    [];
  return { apiKey: collectPoolKeys(prefixes, workspaceEnv)[0] ?? '', endpoint };
}

export async function readPlanMarkdown(
  root: string,
  buildPlanPath?: string | null,
): Promise<string> {
  if (!buildPlanPath) return '';
  try {
    return await fs.readFile(path.join(root, buildPlanPath), 'utf8');
  } catch {
    return '';
  }
}

export function chunkText(text: string): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += 220)
    chunks.push(text.slice(index, index + 220));
  return chunks;
}

/**
 * Hard cap on model round-trips. Read-only exploration is free against the mutation
 * budget, so the turn cap (higher than the mutation budget) is what ultimately stops a
 * runaway loop while still leaving generous room to read and search.
 */
export function resolveMaxTurns(toolBudget: number): number {
  return Math.max(20, Math.min(160, Math.floor(Math.max(1, toolBudget) * 2) + 20));
}

export async function buildAggregatedDiff(
  root: string,
  entries: DiffLedgerEntry[],
): Promise<{
  isGit: boolean;
  unifiedDiff: string;
  files: Array<{ path: string; deleted: boolean; unifiedDiff: string }>;
}> {
  const files = entries.map((entry) => ({
    path: entry.path,
    deleted: entry.deleted,
    unifiedDiff: unifiedDiff(
      entry.path,
      entry.beforeContent,
      entry.deleted ? '' : entry.afterContent,
    ),
  }));

  const git = await new GitManager().diff(root);
  if (!git.unavailable) {
    const combined = [git.stagedDiff, git.diff].filter(Boolean).join('\n');
    const missing = files
      .filter((file) => file.unifiedDiff && !combined.includes(file.path))
      .map((file) => file.unifiedDiff);
    const aggregate = [combined, ...missing].filter(Boolean).join('\n');
    if (aggregate.trim()) return { isGit: true, unifiedDiff: aggregate, files };
  }

  const ledgerDiff = files
    .map((file) => file.unifiedDiff)
    .filter(Boolean)
    .join('\n');
  return { isGit: false, unifiedDiff: ledgerDiff, files };
}

export function runtimeSourceFingerprintForTests(): string {
  return createHash('sha256').update('AgentRuntime').digest('hex');
}


/**
 * End a run the user stopped. Partial edits stay on disk, so snapshot them first (the run's revert
 * checkpoint) and say so; validation and the supervisor are skipped because they would judge, and
 * could mark as verified, work the user never let finish.
 */
export async function finishCancelled(
  ctx: CodeAgentContext,
  emit: AgentRuntimeEmit,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const { createRunRevertCheckpoint, dropEmptyPlaceholders } = await import('../tools/shared');
  await dropEmptyPlaceholders(ctx);
  const made = await createRunRevertCheckpoint(ctx).catch(() => null);
  // Kept where a rewind looks for it, or not offered at all.
  const checkpoint = made && ctx.onCheckpoint && (await Promise.resolve(ctx.onCheckpoint(made)).then(() => true, () => false)) ? made : null;
  const filesChanged = Array.from(ctx.ledger.keys());
  // The wall-clock limit ends the run with a timeout reason, not as a cancel the user asked for (audit tool-loop F9).
  if (signal?.reason?.name === 'TimeoutError') {
    const message = 'The run reached its time limit and was stopped. Changes made so far are kept.';
    await emitRuntime('run.failed', { message, status: 'failed', filesChanged, revertCheckpointId: checkpoint?.id });
    emit({ type: 'agent_done', summary: message, filesChanged });
    return;
  }
  await emitRuntime('run.cancelled', { status: 'cancelled', filesChanged, revertCheckpointId: checkpoint?.id });
  // Without a checkpoint there is nothing to rewind to, so the summary must not promise one (audit CL-8).
  const summary = filesChanged.length
    ? checkpoint
      ? `Run stopped. ${filesChanged.length} file(s) were already changed; rewind to restore them.`
      : `Run stopped. ${filesChanged.length} file(s) were already changed, and no rewind point could be saved, so they stay as they are.`
    : 'Run stopped. No files were changed.';
  emit({ type: 'agent_done', summary, filesChanged });
}

/**
 * The mission this message belongs to: the conversation's session. The whole-mission spend and wall-clock limits are
 * counted across every message of it, in every mode, so plan and ask runs are counted too.
 */
export function missionFor(request: { sessionId?: string; providerId?: string }, root: string, maxTurns: number) {
  return request.sessionId ? { projectRoot: root, missionId: request.sessionId, limits: { turnsMax: maxTurns, ...missionLimitsFromEnv(process.env, isFreeOfCharge(request.providerId ?? '')) } } : undefined;
}
