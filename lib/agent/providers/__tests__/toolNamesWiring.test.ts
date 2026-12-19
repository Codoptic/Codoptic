// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { ChatWithToolsParams } from '../types';

// Phase 5, wiring: the names the provider receives are encoded when they do not fit the provider rule, and the names the
// caller receives are the originals. The Anthropic provider is replaced by a recorder so the test sees the real request.
const recorded: ChatWithToolsParams[] = [];

vi.mock('../anthropic', () => ({
  AnthropicProvider: class {
    id = 'anthropic';
    async chatWithTools(params: ChatWithToolsParams) {
      recorded.push(params);
      const sent = params.tools[0]!.name;
      return { text: '', toolCalls: [{ id: 'c1', name: sent, input: {} }], stopReason: 'tool_use' as const };
    }
  },
}));

const { chatTurnWithTools } = await import('../index');

const SESSION = { id: 'anthropic', model: 'claude-test', apiKey: 'test-key' } as never;
const SAFE = /^[a-zA-Z0-9_-]{1,64}$/;

describe('provider entry point encodes tool names (Phase 5)', () => {
  it('sends a safe name for an MCP tool with a dot, and returns the original name to the caller', async () => {
    recorded.length = 0;
    const turn = await chatTurnWithTools(
      SESSION,
      [
        { role: 'user', content: 'list the items' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'h1', name: 'mcp__docs__list.items', input: {} }] },
        { role: 'tool', content: '', toolResults: [{ toolCallId: 'h1', content: 'ok' }] },
      ],
      [{ name: 'mcp__docs__list.items', description: 'd', inputSchema: { type: 'object', properties: {} } }],
    );
    const sent = recorded[0]!;
    expect(sent.tools[0]!.name).toMatch(SAFE);
    expect(sent.messages[1]!.toolCalls![0]!.name).toBe(sent.tools[0]!.name);
    expect(turn.toolCalls[0]!.name).toBe('mcp__docs__list.items');
  });

  it('leaves built-in names exactly as they were', async () => {
    recorded.length = 0;
    const turn = await chatTurnWithTools(SESSION, [{ role: 'user', content: 'hi' }], [
      { name: 'edit_file', description: 'd', inputSchema: { type: 'object', properties: {} } },
    ]);
    expect(recorded[0]!.tools[0]!.name).toBe('edit_file');
    expect(turn.toolCalls[0]!.name).toBe('edit_file');
  });
});
