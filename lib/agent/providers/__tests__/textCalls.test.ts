/** A reply that is only call markup becomes the call; anything else, above all a quoted page, stays words. */
import { describe, expect, it } from 'vitest';
import { callsWrittenAsText, withWrittenCalls } from '../textCalls';
import { prepareToolNames } from '../toolNames';
import type { AssistantTurn, ToolSpec } from '../types';

const tool = (name: string, properties: Record<string, unknown>): ToolSpec => ({ name, description: name, inputSchema: { type: 'object', properties } });
const TOOLS = [tool('web_search', { query: { type: 'string' } }), tool('read_file', { path: { type: 'string' }, limit: { type: 'number' } })];
const read = (text: string) => callsWrittenAsText(text, TOOLS)?.map((call) => [call.name, call.input]) ?? null;
const turn = (text: string, over: Partial<AssistantTurn> = {}): AssistantTurn => ({ text, toolCalls: [], stopReason: 'end_turn', ...over });

describe('calls written as words', () => {
  it('reads each form, the first as a free model wrote it in a live goal', () => {
    expect(read('<|message_model|>web_search<|content_invoke_tool_json|>{"name":"web_search","args":{"query":"cool roofs"}}<|end_message|>')).toEqual([['web_search', { query: 'cool roofs' }]]);
    expect(read('<tool_call>\n{"name": "web_search", "arguments": {"query": "a"}}\n</tool_call>')).toEqual([['web_search', { query: 'a' }]]);
    expect(read('<tool_call>read_file<arg_key>path</arg_key><arg_value>a.ts</arg_value><arg_key>limit</arg_key><arg_value>20</arg_value></tool_call>')).toEqual([['read_file', { path: 'a.ts', limit: 20 }]]);
    expect(read('<tool_call><function=web_search><parameter=query>\n42\n</parameter></function></tool_call>')).toEqual([['web_search', { query: '42' }]]);
  });

  it('reads several calls in one reply, each with its own id', () => {
    const text = '<|tool_calls_section_begin|><|tool_call_begin|>functions.web_search:0<|tool_call_argument_begin|>{"query":"a"}<|tool_call_end|><|tool_call_begin|>functions.read_file:1<|tool_call_argument_begin|>{"path":"b"}<|tool_call_end|><|tool_calls_section_end|>';
    expect(read(text)).toEqual([['web_search', { query: 'a' }], ['read_file', { path: 'b' }]]);
    expect(new Set(callsWrittenAsText(text, TOOLS)!.map((call) => call.id)).size).toBe(2);
  });

  it('leaves everything else as words', () => {
    const call = '<tool_call>{"name":"web_search","arguments":{"query":"a"}}</tool_call>';
    for (const text of [
      `The page says: ${call}`, `${call} is what the page holds.`, `\`\`\`\n${call}\n\`\`\``,
      '<tool_call>{"name":"delete_everything","arguments":{}}</tool_call>', '<tool_call>{"name":"web_search","arguments":{"query":</tool_call>',
      '<p>Hello</p>', 'Done.', '',
    ]) expect(read(text)).toBeNull();
    const plain = turn('Done.');
    expect(withWrittenCalls(plain, TOOLS)).toBe(plain);
  });

  it('is used for every reply, by the tool’s own name, and not when calls are forbidden or the reply was cut off', () => {
    const long = `mcp:docs/${'x'.repeat(70)}`;
    const names = prepareToolNames([tool(long, {})], []);
    const words = `<tool_call>{"name":"${names.tools[0]!.name}","arguments":{}}</tool_call>`;
    expect(names.decodeTurn(turn(words))).toMatchObject({ text: '', stopReason: 'tool_use', toolCalls: [{ name: long }] });
    const event = names.decodeEvent({ type: 'final', turn: turn(words) });
    expect(event.type === 'final' && event.turn.toolCalls[0]?.name).toBe(long);
    expect(prepareToolNames([tool(long, {})], [], false).decodeTurn(turn(words)).text).toBe(words);
    expect(names.decodeTurn(turn(words, { stopReason: 'max_tokens' })).toolCalls).toEqual([]);
  });
});
