import { MemoryManager, normalizeMemoryPath } from '../memoryManager';
import { type ToolCall } from '@/lib/agent/providers';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { clip, str } from './shared';
import type { ToolHost } from './host';

export async function listMemories(
  host: ToolHost,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const memories = await new MemoryManager().list(ctx.root);
  return {
    content: memories.length ? memories.join('\n') : 'No project memories found under /memories.',
  };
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
  const content = str(call.input.content).trim();
  const reason = str(call.input.reason).trim();
  if (!normalized)
    return {
      content:
        'propose_memory_update requires a path under /memories with extension .md, .txt, or .json.',
      isError: true,
      recoverable: true,
    };
  if (!content)
    return {
      content: 'propose_memory_update requires non-empty content.',
      isError: true,
      recoverable: true,
    };
  ctx.memoryUpdateProposals ??= [];
  ctx.memoryUpdateProposals.push({ path: normalized, content, reason });
  await ctx.emitRuntime('memory.update.proposed', { path: normalized, reason });
  return {
    content: `Proposed memory update for ${normalized}. No files were written; the parent/user approval gate must apply it later.`,
  };
}
