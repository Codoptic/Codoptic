import { describe, expect, it } from 'vitest';
import type { ToolSpec } from '@/lib/agent/providers';
import { codeModeToolSpecs } from '../tools/specs';

// Long-horizon audit, group D (H2): the tools array is part of the cached prompt prefix. Its order must not depend
// on the order an MCP server happens to list its tools in, or the cache misses when the server reorders them.

function mcpSpec(name: string): ToolSpec {
  return { name, description: `${name} from a server`, inputSchema: { type: 'object', properties: {} } } as ToolSpec;
}

describe('the offered tool list has a fixed order (audit H2)', () => {
  it('orders loaded MCP tools by name, whatever order the server listed them in', () => {
    const loaded = new Set(['mcp__b__two', 'mcp__a__one', 'mcp__c__three']);
    const forward = codeModeToolSpecs(loaded, [mcpSpec('mcp__a__one'), mcpSpec('mcp__b__two'), mcpSpec('mcp__c__three')]);
    const reversed = codeModeToolSpecs(loaded, [mcpSpec('mcp__c__three'), mcpSpec('mcp__b__two'), mcpSpec('mcp__a__one')]);
    const names = (specs: ToolSpec[]) => specs.map((spec) => spec.name).filter((name) => name.startsWith('mcp__'));
    expect(names(reversed)).toEqual(names(forward));
    expect(names(forward)).toEqual(['mcp__a__one', 'mcp__b__two', 'mcp__c__three']);
  });

  it('keeps the same order when the set of loaded tools is built in a different order', () => {
    const specs = [mcpSpec('mcp__a__one'), mcpSpec('mcp__b__two')];
    const one = codeModeToolSpecs(new Set(['mcp__a__one', 'mcp__b__two']), specs).map((spec) => spec.name);
    const two = codeModeToolSpecs(new Set(['mcp__b__two', 'mcp__a__one']), specs).map((spec) => spec.name);
    expect(two).toEqual(one);
  });
});
