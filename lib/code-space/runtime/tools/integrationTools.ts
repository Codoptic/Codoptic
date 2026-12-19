import { type ToolCall } from '@/lib/agent/providers';
import { parseMcpToolName } from '../mcpRuntime';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { str } from './shared';
import { CODE_MODE_TOOL_SPECS } from './specs';
import type { ToolHost } from './host';

export function toolSearch(host: ToolHost, call: ToolCall, ctx?: CodeAgentContext): ToolExecutionResult {
  const query = str(call.input.query).toLowerCase();
  const names = CODE_MODE_TOOL_SPECS.map((spec) => spec.name).filter(
    (name) => !query || name.includes(query),
  );
  // Deferred MCP tools match on name or description. Their descriptions come back as tool output, never as instructions.
  const mcp = (ctx?.mcp?.toolSpecs() ?? []).filter(
    (spec) => !query || spec.name.includes(query) || spec.description.toLowerCase().includes(query),
  );
  const mcpLines = mcp.slice(0, 20).map((spec) => `${spec.name} (MCP, load with load_tools): ${spec.description.slice(0, 120)}`);
  const all = [...(names.length ? [`Matching tools: ${names.join(', ')}`] : []), ...mcpLines];
  return {
    content: all.length ? all.join('\n') : `No tools matched "${query}".`,
  };
}

export async function invokeMcp(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  // Only the tool named in the gated call runs. An input field such as `tool` cannot pick another one (audit MCP-1).
  const parsed = parseMcpToolName(call.name);
  if (!parsed)
    return { content: `Invalid MCP tool name ${call.name}.`, isError: true, recoverable: true };
  if (!ctx.mcp)
    return {
      content: `The MCP tool ${call.name} is not available in this run.`,
      isError: true,
      recoverable: false,
    };
  // The gated call's input is the tool's own arguments: the name, not an input field, picks the tool.
  const result = await ctx.mcp.invoke(call.name, call.input);
  return { content: result.text, isError: result.isError, recoverable: false };
}
