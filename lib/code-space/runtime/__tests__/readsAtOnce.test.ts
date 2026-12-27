import { describe, expect, it, vi } from 'vitest';
import { CodeAgentLoop } from '../codeAgentLoop';

describe('calls sent in one turn', () => {
  const started = (names: string[]) => {
    const execute = vi.fn(async () => ({ content: '' }));
    const calls = names.map((name, index) => ({ id: `c${index}`, name, input: { path: `f${index}.ts` } }));
    const tools = [...new Set(names)].map((name) => ({ name, description: '', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }));
    const loop = Object.assign(Object.create(CodeAgentLoop.prototype) as object, { executor: { execute } }) as unknown as { prefetchReads(turn: unknown, ctx: unknown, tools: unknown): unknown };
    loop.prefetchReads({ toolCalls: calls }, { root: '/tmp' }, tools);
    return (execute.mock.calls as unknown as Array<[{ id: string }]>).map(([call]) => call.id);
  };

  it('starts reads together, up to the first call that can change something', () => {
    expect(started(['read_file', 'read_file', 'read_file'])).toEqual(['c0', 'c1', 'c2']);
    expect(started(['read_file', 'read_file', 'edit_file', 'read_file'])).toEqual(['c0', 'c1']);
    // Read early, the file would be shown as it was before the edit.
    expect(started(['edit_file', 'read_file', 'read_file'])).toEqual([]);
  });
});
