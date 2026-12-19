import { type ToolCall } from '@/lib/agent/providers';
import { parseMcpToolName, loadMcpConfig, invokeMcpTool } from '../mcpRuntime';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { str } from './shared';
import { CODE_MODE_TOOL_SPECS } from './specs';
import type { ToolHost } from './host';

export function toolSearch(host: ToolHost, call: ToolCall): ToolExecutionResult {
  const query = str(call.input.query).toLowerCase();
  const names = CODE_MODE_TOOL_SPECS.map((spec) => spec.name).filter(
    (name) => !query || name.includes(query),
  );
  return {
    content: names.length ? `Matching tools: ${names.join(', ')}` : `No tools matched "${query}".`,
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
  try {
    const config = await loadMcpConfig(ctx.root);
    return {
      content: await invokeMcpTool(config, parsed.server, parsed.tool, call.input.arguments),
    };
  } catch (error) {
    return {
      content: error instanceof Error ? error.message : String(error),
      isError: true,
      recoverable: false,
    };
  }
}
