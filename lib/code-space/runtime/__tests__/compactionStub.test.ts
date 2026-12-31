import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { wipeOldToolResults } from '../compactionEngine';

const big = (label: string) => `${label}\n${'x'.repeat(400)}`;

function thread(results: Array<{ id: string; name: string; input: Record<string, unknown>; content: string }>): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'user', content: 'Task' }];
  for (const result of results) {
    messages.push({ role: 'assistant', content: '', toolCalls: [{ id: result.id, name: result.name, input: result.input }] });
    messages.push({ role: 'tool', content: '', toolResults: [{ toolCallId: result.id, content: result.content }] });
  }
  return messages;
}

const stubOf = (messages: ChatMessage[], id: string) => messages.flatMap((m) => m.toolResults ?? []).find((r) => r.toolCallId === id)!.content;

describe('a wiped tool result leaves a stub that says how to get it back', () => {
  it('names the exact read_file call that returns the same text', () => {
    const input = { path: 'src/app.ts', offset: 40, limit: 30 };
    const messages = thread([
      { id: 'r1', name: 'read_file', input, content: big('src/app.ts (lines 40-69 of 300):') },
      { id: 'r2', name: 'read_file', input: { path: 'b.ts' }, content: big('b.ts') },
      { id: 'r3', name: 'read_file', input: { path: 'c.ts' }, content: big('c.ts') },
      { id: 'r4', name: 'read_file', input: { path: 'd.ts' }, content: big('d.ts') },
      { id: 'r5', name: 'read_file', input: { path: 'e.ts' }, content: big('e.ts') },
    ]);
    const wiped = wipeOldToolResults(messages, 4);
    const stub = stubOf(wiped, 'r1');
    expect(stub).toMatch(/\[prior tool result wiped: read_file src\/app\.ts, \d+ characters\. Get it back exactly with read_file /);
    const exact = /Get it back exactly with read_file (\{.*\})\.\]/.exec(stub)?.[1];
    expect(JSON.parse(exact!)).toEqual(input);
  });

  it('points at the stored artifact when the result named one', () => {
    const artifact = 'artifact:run-1:command:0a1b2c3d4e5f';
    const messages = thread([
      { id: 'c1', name: 'run_command', input: { command: 'npm test' }, content: `[failed] npm test\nartifactId: ${artifact}\n\n${big('log')}` },
      ...Array.from({ length: 4 }, (_, i) => ({ id: `k${i}`, name: 'read_file', input: { path: `k${i}.ts` }, content: big(`k${i}`) })),
    ]);
    const stub = stubOf(wipeOldToolResults(messages, 4), 'c1');
    expect(stub).toContain(`Get it back exactly with read_artifact id=${artifact}.]`);
  });

  it('says nothing is stored for a result that cannot be fetched again', () => {
    const messages = thread([
      { id: 'e1', name: 'edit_file', input: { edits: [] }, content: big('edited') },
      ...Array.from({ length: 4 }, (_, i) => ({ id: `k${i}`, name: 'read_file', input: { path: `k${i}.ts` }, content: big(`k${i}`) })),
    ]);
    const stub = stubOf(wipeOldToolResults(messages, 4), 'e1');
    expect(stub).toContain('nothing stored');
    // Told to run the call again, a model would make the same change twice.
    expect(stub).toMatch(/the change it made stands.*do not make the change again/);
    expect(stub).not.toMatch(/run the call again|Get it back/);
    expect(stub).not.toMatch(/read_file \{/);
  });

  it('never wipes a stub twice, so the first way back is not overwritten', () => {
    const messages = thread([
      { id: 'r1', name: 'read_file', input: { path: 'a.ts' }, content: big('a') },
      ...Array.from({ length: 4 }, (_, i) => ({ id: `k${i}`, name: 'read_file', input: { path: `k${i}.ts` }, content: big(`k${i}`) })),
    ]);
    const once = wipeOldToolResults(messages, 4);
    const twice = wipeOldToolResults(once, 4);
    expect(stubOf(twice, 'r1')).toBe(stubOf(once, 'r1'));
  });
});
