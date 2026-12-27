import { describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '../tools/context';
import type { ToolHost } from '../tools/host';
import { toolSearch } from '../tools/integrationTools';

// Audit F6: a broad search showed twenty MCP tools and did not say that more matched.
function ctxWith(count: number): CodeAgentContext {
  const specs = Array.from({ length: count }, (_, i) => ({ name: `mcp__big__op_${i}`, description: 'does a thing', inputSchema: {} }));
  return { mcp: { toolSpecs: () => specs, unavailableNotices: () => [] } } as unknown as CodeAgentContext;
}

function search(ctx: CodeAgentContext, input: Record<string, unknown>): string {
  const call = { id: 't1', name: 'tool_search', input } as unknown as ToolCall;
  return toolSearch({} as ToolHost, call, ctx).content as string;
}

describe('tool_search paging (audit F6)', () => {
  it('says how many more match and the offset to ask for', () => {
    const text = search(ctxWith(60), { query: '' });
    expect(text).toContain('mcp__big__op_0 ');
    expect(text).not.toContain('mcp__big__op_20 ');
    expect(text).toContain('40 more MCP tools match');
    expect(text).toContain('offset 20');
  });

  it('shows the next page and the last page without a note', () => {
    const second = search(ctxWith(60), { query: '', offset: 20 });
    expect(second).toContain('mcp__big__op_20 ');
    expect(second).toContain('offset 40');
    const last = search(ctxWith(60), { query: '', offset: 40 });
    expect(last).toContain('mcp__big__op_59 ');
    expect(last).not.toContain('more MCP tool');
  });

  it('adds no note when everything fits in one page', () => {
    expect(search(ctxWith(5), { query: '' })).not.toContain('more MCP tool');
  });
});
