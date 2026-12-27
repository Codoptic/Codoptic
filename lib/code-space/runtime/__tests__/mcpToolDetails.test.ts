import { describe, expect, it } from 'vitest';
import { McpManager } from '../mcp/manager';

// Audit decision 5: each tool on a server's row says what the server claims it does, and whether it may change things.
function managerWith(entries: Array<{ tool: string; annotations?: Record<string, boolean> }>): McpManager {
  const manager = new McpManager({ root: '/nowhere', workspaceTrusted: false, servers: [] });
  const catalogue = (manager as unknown as { catalogue: Map<string, unknown> }).catalogue;
  for (const entry of entries) {
    catalogue.set(`mcp__docs__${entry.tool}`, { server: 'docs', tool: entry.tool, description: '', inputSchema: {}, annotations: entry.annotations, pin: 'p', changed: false });
  }
  return manager;
}

describe('tool details for the server row (decision 5)', () => {
  it('marks a tool that may delete or change things, and not one that only reads', () => {
    const manager = managerWith([
      { tool: 'wipe', annotations: { destructiveHint: true } },
      { tool: 'read', annotations: { readOnlyHint: true, destructiveHint: true } },
      { tool: 'plain' },
    ]);
    expect(manager.toolDetailsOf('docs')).toEqual([
      { name: 'wipe', changes: true, note: 'may delete or change things' },
      { name: 'read', changes: false, note: 'says it only reads' },
      { name: 'plain', changes: false, note: '' },
    ]);
  });
});
