import { neverAsks } from '../fullAccess';
import { formatBudget, MemoryManager, normalizeMemoryPath } from '../memoryManager';
import { saveMemoryWithUndo } from '../memoryUndo';
import { addMemoryProposal, MAX_MEMORY_PROPOSAL_CHARS } from '../learning/learningStore';
import { formatAutonomyBlockedToolMessage } from '../autonomyPolicy';
import { type ToolCall } from '@/lib/agent/providers';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { clip, str } from './shared';
import type { ToolHost } from './host';

export async function listMemories(
  host: ToolHost,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const { files, budget } = await new MemoryManager().inventory(ctx.root);
  if (!files.length) return { content: 'No project memories found under /memories.' };
  // Old memories are marked, never removed: the person decides whether they still hold.
  const lines = files.map((item) => `${item.path}${item.stale ? ' (OLD: not used for 30 days or more)' : ''}`);
  return { content: [...lines, formatBudget(budget)].join('\n') };
}

export async function readMemory(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const normalized = normalizeMemoryPath(str(call.input.path));
  if (!normalized)
    return {
      content: 'read_memory requires a path under /memories with extension .md, .txt, or .json.',
      isError: true,
      recoverable: true,
    };
  const entry = await new MemoryManager().read(ctx.root, normalized);
  if (!entry)
    return {
      content: `Memory not found or unreadable: ${normalized}`,
      isError: true,
      recoverable: true,
    };
  await ctx.emitRuntime('memory.read', { path: entry.path });
  return {
    content: clip(
      `--- MEMORY ${entry.path} (${entry.title}) ---\n${entry.content}${entry.truncated ? '\n[TRUNCATED]' : ''}`,
    ),
  };
}

export async function proposeMemoryUpdate(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const normalized = normalizeMemoryPath(str(call.input.path));
  // Weaker models send the text as `text` (live probe P35, rerun 1, attempts 2 and 3); the text is unambiguous, so take it.
  const content = (str(call.input.content) || str(call.input.text)).trim();
  const reason = str(call.input.reason).trim();
  if (!normalized || !content) {
    // Name every field that is missing at once, with an example: a model that sent the right text under the wrong name
    // (`text`) or left the path out gave the tool up after a one-field message (live probe P35).
    const missing = [
      ...(!normalized ? ['"path" (a file under memories/ ending in .md, .txt or .json, for example memories/user-preferences.md)'] : []),
      ...(!content ? ['"content" (the text to remember, not empty)'] : []),
    ];
    return {
      content: `propose_memory_update is missing ${missing.join(' and ')}. Send the whole call again with "path", "content" and "reason".`,
      isError: true,
      recoverable: true,
    };
  }
  ctx.memoryUpdateProposals ??= [];
  ctx.memoryUpdateProposals.push({ path: normalized, content, reason });
  await ctx.emitRuntime('memory.update.proposed', { path: normalized, reason });

  // The tool used to report "proposed" while nothing ever consumed the proposal, so the agent told the
  // user about a memory that was never saved. A memory is a project file write: it follows the same
  // autonomy gate as edit_file and says plainly whether it was saved.
  // Read-only modes and Confirm (suggest_only) mode propose changes; they never write them.
  const proposalOnly = ctx.permissionMode === 'plan' || ctx.permissionMode === 'ask' ? `${ctx.permissionMode} mode is read-only` : ctx.autonomy === 'suggest_only' ? 'this run only proposes changes' : '';
  if (proposalOnly) {
    return { content: `Memory update for ${normalized} was recorded as a proposal but NOT saved: ${proposalOnly}. Tell the user it is not stored.` };
  }
  const decision = host.decide('edit_file', ctx.autonomy);
  if (decision.permission === 'blocked') {
    return {
      content: `Memory update for ${normalized} was recorded as a proposal but NOT saved: ${formatAutonomyBlockedToolMessage('propose_memory_update', ctx.autonomy, decision.reason)} Tell the user it is not stored.`,
    };
  }
  if (decision.permission === 'approval_required') {
    const parked = await host.parkApproval(call, ctx, 'propose_memory_update', decision.reason);
    if (parked) return parked;
  }
  // Full Access never waits for a yes, and an approval just given is one. Otherwise the write waits in the learning panel, as lessons do.
  if (decision.permission === 'approval_required' || neverAsks(ctx)) {
    // The save is undoable for a short while, on the same tool line: no second row.
    const saved = await saveMemoryWithUndo(ctx.root, { path: normalized, content, reason });
    await ctx.emitRuntime('memory.update.applied', { path: normalized });
    return { content: `Saved memory ${normalized}.`, ...(saved.undo ? { undo: saved.undo } : {}) };
  }
  if (content.length > MAX_MEMORY_PROPOSAL_CHARS) {
    return { content: `Memory ${normalized} is ${content.length} characters, over the ${MAX_MEMORY_PROPOSAL_CHARS} allowed. Send a shorter memory, or split it across files.`, isError: true, recoverable: true };
  }
  const held = await addMemoryProposal(ctx.root, { runId: ctx.runId, path: normalized, content, reason });
  if (!held) return { content: `This memory for ${normalized} was proposed before, so it is not proposed again and NOT saved now.` };
  await ctx.emitRuntime('memory.update.held', { path: normalized });
  return { content: `Memory update for ${normalized} is waiting for the person's approval in the learning panel and is NOT saved yet. Tell the user it is not stored.` };
}
