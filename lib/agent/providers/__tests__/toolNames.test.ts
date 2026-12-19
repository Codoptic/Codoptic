import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolSpec } from '../types';
import { isProviderSafeName, prepareToolNames, providerToolName } from '../toolNames';

// Phase 5: provider tool names must match ^[a-zA-Z0-9_-]{1,64}$. MCP names can contain '.' and run past 64 characters,
// so they are sent under a reversible encoded name and mapped back on the way in. Safe names are never changed.

const SAFE = /^[a-zA-Z0-9_-]{1,64}$/;
const spec = (name: string): ToolSpec => ({ name, description: 'd', inputSchema: { type: 'object', properties: {} } });

describe('provider tool names (Phase 5)', () => {
  it('leaves names that already fit the provider rule unchanged', () => {
    expect(isProviderSafeName('edit_file')).toBe(true);
    expect(providerToolName('edit_file')).toBe('edit_file');
    expect(providerToolName('mcp__docs__search-v2')).toBe('mcp__docs__search-v2');
  });

  it('encodes a name with a dot into a safe name of at most 64 characters', () => {
    const encoded = providerToolName('mcp__docs__list.items');
    expect(encoded).toMatch(SAFE);
    expect(encoded).not.toBe('mcp__docs__list.items');
  });

  it('encodes a name longer than 64 characters into a safe name', () => {
    const long = `mcp__${'s'.repeat(30)}__${'t'.repeat(64)}`;
    expect(providerToolName(long)).toMatch(SAFE);
  });

  it('is deterministic and keeps distinct names apart', () => {
    expect(providerToolName('mcp__a__x.y')).toBe(providerToolName('mcp__a__x.y'));
    expect(providerToolName('mcp__a__x.y')).not.toBe(providerToolName('mcp__a__x_y'));
    expect(providerToolName('mcp__a__x.y')).not.toBe(providerToolName('mcp__b__x.y'));
  });

  it('round-trips every name back to its original', () => {
    const names = ['edit_file', 'mcp__docs__list.items', `mcp__${'s'.repeat(30)}__${'t'.repeat(64)}`, 'mcp__a__x_y'];
    const prepared = prepareToolNames(names.map(spec), []);
    for (const name of names) {
      const encoded = prepared.tools.find((tool) => prepared.toOriginal(tool.name) === name)?.name;
      expect(encoded).toBeDefined();
      expect(prepared.toOriginal(encoded!)).toBe(name);
    }
  });

  it('maps a name the provider does not know back unchanged, so the executor refuses it', () => {
    const prepared = prepareToolNames([spec('edit_file')], []);
    expect(prepared.toOriginal('not_a_tool')).toBe('not_a_tool');
  });

  it('refuses two originals that would share an encoded name', () => {
    const encodedOfDot = providerToolName('mcp__a__x.y');
    expect(() => prepareToolNames([spec('mcp__a__x.y'), spec(encodedOfDot)], [])).toThrow(/collide/);
  });

  it('encodes the tool calls already in the history and decodes a returned turn', () => {
    const messages: ChatMessage[] = [
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'mcp__docs__list.items', input: {} }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'c1', content: 'ok' }] },
    ];
    const prepared = prepareToolNames([spec('mcp__docs__list.items')], messages);
    const sentCall = prepared.messages[0]?.toolCalls?.[0];
    expect(sentCall?.name).toMatch(SAFE);
    expect(messages[0]?.toolCalls?.[0]?.name).toBe('mcp__docs__list.items');

    const turn: AssistantTurn = {
      text: '',
      toolCalls: [{ id: 'c2', name: sentCall!.name, input: {} }],
      stopReason: 'tool_use',
    };
    expect(prepared.decodeTurn(turn).toolCalls[0]?.name).toBe('mcp__docs__list.items');
  });

  it('decodes stream events: tool name deltas and the final turn', () => {
    const prepared = prepareToolNames([spec('mcp__docs__list.items')], []);
    const encoded = prepared.tools[0]!.name;
    const delta: ChatWithToolsStreamEvent = { type: 'tool_call_delta', toolCallId: 'c', name: encoded };
    expect(prepared.decodeEvent(delta)).toEqual({ type: 'tool_call_delta', toolCallId: 'c', name: 'mcp__docs__list.items' });
    const final: ChatWithToolsStreamEvent = {
      type: 'final',
      turn: { text: '', toolCalls: [{ id: 'c', name: encoded, input: {} }], stopReason: 'tool_use' },
    };
    const decoded = prepared.decodeEvent(final);
    expect(decoded.type === 'final' && decoded.turn.toolCalls[0]?.name).toBe('mcp__docs__list.items');
    const text: ChatWithToolsStreamEvent = { type: 'text_delta', delta: 'hi' };
    expect(prepared.decodeEvent(text)).toBe(text);
  });
});
