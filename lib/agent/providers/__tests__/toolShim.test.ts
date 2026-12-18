// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { flattenToolMessages, parseShimResponse, runToolShimTurn } from '../toolShim';
import type { ChatMessage, ToolSpec } from '../types';

const tools: ToolSpec[] = [
  {
    name: 'read_file',
    description: 'Read a file',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
];

describe('flattenToolMessages (prompt built for the shim)', () => {
  it('puts the protocol and tool catalog in a leading system message', () => {
    const flattened = flattenToolMessages([{ role: 'user', content: 'hi' }], tools);
    expect(flattened[0]?.role).toBe('system');
    expect(flattened[0]?.content).toContain('Respond with exactly one JSON object');
    expect(flattened[0]?.content).toContain('- read_file: Read a file');
    expect(flattened[0]?.content).toContain('"required":["path"]');
    expect(flattened[1]).toEqual({ role: 'user', content: 'hi' });
  });

  it('says so when no tools are available', () => {
    const flattened = flattenToolMessages([{ role: 'user', content: 'hi' }], []);
    expect(flattened[0]?.content).toContain('No tools are available');
  });

  it('folds system messages into the leading system prompt, keeping the protocol', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 'You are the agent.' },
      { role: 'user', content: 'go' },
    ];
    const flattened = flattenToolMessages(messages, tools);
    expect(flattened.filter((m) => m.role === 'system')).toHaveLength(1);
    expect(flattened[0]?.content).toContain('You are the agent.');
    expect(flattened[0]?.content).toContain('Respond with exactly one JSON object');
  });

  it('renders prior tool calls and results as readable text, marking errors', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'read it' },
      {
        role: 'assistant',
        content: 'Reading now.',
        toolCalls: [{ id: 'read_file#0', name: 'read_file', input: { path: 'a.ts' } }],
      },
      {
        role: 'tool',
        content: '',
        toolResults: [
          { toolCallId: 'read_file#0', content: 'const a = 1;' },
          { toolCallId: 'read_file#1', content: 'ENOENT', isError: true },
        ],
      },
    ];
    const flattened = flattenToolMessages(messages, tools);
    const assistant = flattened.find((m) => m.role === 'assistant');
    expect(assistant?.content).toBe('Reading now.\n{"tool":"read_file","input":{"path":"a.ts"}}');
    // All results of one tool turn are joined into a single user message.
    expect(flattened[flattened.length - 1]).toEqual({
      role: 'user',
      content: 'Tool result (read_file#0):\nconst a = 1;\n\nTool result (read_file#1) [ERROR]:\nENOENT',
    });
  });

  it('turns an empty tool turn into an explicit placeholder', () => {
    const flattened = flattenToolMessages([{ role: 'tool', content: '' }], tools);
    expect(flattened[flattened.length - 1]).toEqual({ role: 'user', content: 'Tool result: (empty)' });
  });
});

describe('parseShimResponse (model text to AssistantTurn)', () => {
  it('reads arguments the model wrote as a JSON string, and never runs a call with silently emptied arguments', () => {
    const encoded = parseShimResponse('{"tool": "read_file", "input": "{\\"path\\": \\"a.ts\\"}"}');
    expect(encoded.toolCalls[0]?.input).toEqual({ path: 'a.ts' });
    const garbled = parseShimResponse('{"tool": "read_file", "input": "path=a.ts"}');
    expect(garbled.toolCalls[0]?.input).toEqual({});
  });

  it('parses a valid tool call into one runnable call with the thought as text', () => {
    const turn = parseShimResponse('{"thought": "need the file", "tool": "read_file", "input": {"path": "a.ts"}}');
    expect(turn).toEqual({
      text: 'need the file',
      toolCalls: [{ id: 'read_file#0', name: 'read_file', input: { path: 'a.ts' } }],
      stopReason: 'tool_use',
    });
  });

  it('accepts a tool call wrapped in a markdown json fence', () => {
    const turn = parseShimResponse('```json\n{"thought":"t","tool":"read_file","input":{"path":"b.ts"}}\n```');
    expect(turn.stopReason).toBe('tool_use');
    expect(turn.toolCalls).toEqual([{ id: 'read_file#0', name: 'read_file', input: { path: 'b.ts' } }]);
  });

  it('keeps only the first object when the model returns several calls in one turn', () => {
    const raw = '{"tool":"read_file","input":{"path":"a.ts"}}\n{"tool":"read_file","input":{"path":"b.ts"}}';
    const turn = parseShimResponse(raw);
    expect(turn.toolCalls).toEqual([{ id: 'read_file#0', name: 'read_file', input: { path: 'a.ts' } }]);
  });

  it('does not produce a runnable call from truncated JSON', () => {
    const turn = parseShimResponse('{"thought":"x","tool":"read_file","input":{"path":"a.t');
    expect(turn.toolCalls).toEqual([]);
    expect(turn.stopReason).toBe('end_turn');
    expect(turn.text).toBe('{"thought":"x","tool":"read_file","input":{"path":"a.t');
  });

  it('does not produce a runnable call from JSON with a trailing comma', () => {
    const turn = parseShimResponse('{"tool":"read_file","input":{"path":"a.ts",}}');
    expect(turn.toolCalls).toEqual([]);
    expect(turn.stopReason).toBe('end_turn');
  });

  it('passes an unknown tool name through; rejection happens downstream in the tool executor', () => {
    const turn = parseShimResponse('{"tool":"delete_everything","input":{}}');
    expect(turn.stopReason).toBe('tool_use');
    expect(turn.toolCalls).toEqual([{ id: 'delete_everything#0', name: 'delete_everything', input: {} }]);
  });

  it('replaces a non-object input with an empty object', () => {
    expect(parseShimResponse('{"tool":"read_file","input":["a.ts"]}').toolCalls[0]?.input).toEqual({});
    expect(parseShimResponse('{"tool":"read_file"}').toolCalls[0]?.input).toEqual({});
  });

  it('returns a final answer as end_turn text', () => {
    const turn = parseShimResponse('{"thought":"done","final":"The file defines a constant."}');
    expect(turn).toEqual({ text: 'The file defines a constant.', toolCalls: [], stopReason: 'end_turn' });
  });

  it('treats plain prose as the final answer', () => {
    const turn = parseShimResponse('  Here is my answer in plain words.  ');
    expect(turn).toEqual({ text: 'Here is my answer in plain words.', toolCalls: [], stopReason: 'end_turn' });
  });
});

describe('runToolShimTurn', () => {
  it('flattens messages, hands them to the completion function and parses its reply', async () => {
    let received: ChatMessage[] = [];
    const turn = await runToolShimTurn([{ role: 'user', content: 'read a.ts' }], tools, async (flattened) => {
      received = flattened;
      return '{"thought":"ok","tool":"read_file","input":{"path":"a.ts"}}';
    });
    expect(received[0]?.role).toBe('system');
    expect(received[received.length - 1]).toEqual({ role: 'user', content: 'read a.ts' });
    expect(turn.toolCalls).toEqual([{ id: 'read_file#0', name: 'read_file', input: { path: 'a.ts' } }]);
  });
});

describe('runToolShimTurn repair retry (audit R10)', () => {
  const messages = [{ role: 'user' as const, content: 'go' }];

  it('asks once for a valid JSON decision when the first reply is prose, then uses the repaired one', async () => {
    const replies = ['Sure, let me look at the file first.', '{"thought":"x","tool":"read_file","input":{"path":"a.ts"}}'];
    const complete = vi.fn(async () => replies.shift()!);
    const turn = await runToolShimTurn(messages, tools, complete);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(turn.stopReason).toBe('tool_use');
    expect(turn.toolCalls[0]?.input).toEqual({ path: 'a.ts' });
    const second = (complete.mock.calls[1] as unknown as [ChatMessage[]])[0];
    expect(second.at(-1)?.content).toMatch(/not valid/);
  });

  it('does not retry a valid decision, and falls back to the raw text if the repair is also invalid', async () => {
    const ok = vi.fn(async () => '{"thought":"x","final":"done"}');
    expect((await runToolShimTurn(messages, tools, ok)).text).toBe('done');
    expect(ok).toHaveBeenCalledTimes(1);

    const bad = vi.fn(async () => 'still just words');
    const turn = await runToolShimTurn(messages, tools, bad);
    expect(bad).toHaveBeenCalledTimes(2);
    expect(turn).toMatchObject({ text: 'still just words', toolCalls: [], stopReason: 'end_turn' });
  });

  it('does not retry when no tools are offered', async () => {
    const complete = vi.fn(async () => 'plain answer');
    await runToolShimTurn(messages, [], complete);
    expect(complete).toHaveBeenCalledTimes(1);
  });
});
