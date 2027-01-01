import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { applyLayeredCompact, buildWorkState, latestRuledOut, structuredCompactSummary } from '../compactionEngine';

const call = (id: string, name: string, input: Record<string, unknown>, content = ''): ChatMessage => ({ role: 'assistant', content, toolCalls: [{ id, name, input }] });
const result = (id: string, content: string, isError = false): ChatMessage => ({ role: 'tool', content: '', toolResults: [{ toolCallId: id, content, isError }] });

/** One read turn of filler, so a thread grows past the cut the compaction makes. */
function filler(n: number): ChatMessage[] {
  return [call(`f${n}`, 'read_file', { path: `docs/note-${n}.md` }), result(`f${n}`, `note ${n} body`), { role: 'assistant', content: `Read note ${n}.` }];
}

/** One compaction as the loop makes it: the working state of the thread, then the summary cut at the tail. */
function compactOnce(messages: ChatMessage[]): ChatMessage[] {
  const summary = structuredCompactSummary({ task: 'Fix the parser so nested quotes parse', workState: buildWorkState(messages) });
  return applyLayeredCompact(messages, summary, undefined, { keepTail: 6 }).messages;
}

/** A run where one approach is tried, fails its test, and is dropped with a reason: the way a person's run goes. */
function runWithDroppedApproach(): ChatMessage[] {
  return [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Fix the parser so nested quotes parse.' },
    call('1', 'edit_file', { edits: [{ path: 'src/parse.ts', search: 'a', replace: 'b', reason: 'regex' }] }, 'Trying a regex first.'),
    result('1', 'applied'),
    call('2', 'run_command', { command: 'npm test' }),
    result('2', '# fail 1'),
    call('3', 'restore_checkpoint', { checkpointRef: 'cp1', reason: 'the regex cannot match nested quotes' }, 'The regex approach won\'t work because it cannot match nested quotes.'),
    result('3', 'Restored 1 file.'),
    ...filler(1),
    ...filler(2),
    ...filler(3),
    ...filler(4),
  ];
}

describe('ruled-out approaches across compactions', () => {
  it('keeps a dropped approach and its reason through two compactions', () => {
    const first = compactOnce(runWithDroppedApproach());
    const afterFirst = first.map((message) => message.content).join('\n');
    expect(afterFirst).toContain('The regex approach');
    expect(afterFirst).toContain('cannot match nested quotes');

    const thread = [...first, ...filler(5), ...filler(6), ...filler(7), ...filler(8)];
    const second = compactOnce(thread);
    const afterSecond = second.map((message) => message.content).join('\n');
    expect(afterSecond).toContain('The regex approach');
    expect(afterSecond).toContain('it cannot match nested quotes');
  });

  it('takes an approach stated in the run\'s own words, without a restore', () => {
    const thread: ChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Fix the parser so nested quotes parse.' },
      { role: 'assistant', content: 'Ruled out: a tokenizer that splits on quotes because it loses the nesting.' },
      { role: 'assistant', content: 'Next I will read the parser.' },
      ...filler(1),
      ...filler(2),
      ...filler(3),
      ...filler(4),
    ];
    expect(latestRuledOut(thread)).toEqual([{ approach: 'a tokenizer that splits on quotes', reason: 'it loses the nesting' }]);
  });

  it('drops an approach once a later edit to the same file passes the check', () => {
    const thread = [
      ...runWithDroppedApproach().slice(0, 8),
      call('9', 'edit_file', { edits: [{ path: 'src/parse.ts', search: 'x', replace: 'y', reason: 'tokens' }] }),
      result('9', 'applied'),
      call('10', 'run_command', { command: 'npm test' }),
      result('10', 'ok'),
      ...filler(1),
      ...filler(2),
    ];
    expect(latestRuledOut(thread)).toEqual([]);
  });

  it('keeps ordinary wording that is not a dead end', () => {
    const thread: ChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Fix it.' },
      { role: 'assistant', content: 'Nothing has been ruled out yet. The test file is long.' },
      { role: 'assistant', content: 'The build output is in dist.' },
      ...filler(1),
      ...filler(2),
    ];
    expect(latestRuledOut(thread)).toEqual([]);
  });

  it('keeps the latest twelve, one line each', () => {
    const thread: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix it.' }];
    for (let n = 1; n <= 14; n += 1) thread.push({ role: 'assistant', content: `Ruled out: approach number ${n} because reason ${n} failed.` });
    thread.push(...filler(1), ...filler(2));
    const kept = latestRuledOut(thread);
    expect(kept).toHaveLength(12);
    expect(kept[0]).toEqual({ approach: 'approach number 3', reason: 'reason 3 failed' });
    expect(kept.at(-1)).toEqual({ approach: 'approach number 14', reason: 'reason 14 failed' });
  });
});

describe('plan and done checks across compactions', () => {
  it('keeps each step state and each requirement with its status through two compactions', () => {
    const thread: ChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Fix the parser so nested quotes parse.' },
      call('1', 'declare_work', { kind: 'bug_fix', requirements: ['Nested quotes parse', 'Existing tests still pass'] }),
      result('1', 'ok'),
      call('2', 'mark_requirement', { id: 'R1', status: 'met', evidence: [{ command: 'npm test' }] }),
      result('2', 'marked'),
      call('3', 'todo_write', { todos: [{ id: 't1', text: 'Write the failing test', done: true }, { id: 't2', text: 'Fix the parser', done: false }] }),
      result('3', 'ok'),
      ...filler(1),
      ...filler(2),
      ...filler(3),
      ...filler(4),
    ];
    const first = compactOnce(thread);
    const second = compactOnce([...first, ...filler(5), ...filler(6), ...filler(7), ...filler(8)]);
    const text = second.map((message) => message.content).join('\n');
    expect(text).toContain('R1 [met]: Nested quotes parse');
    expect(text).toContain('R2 [open]: Existing tests still pass');
    expect(text).toContain('[x] Write the failing test');
    expect(text).toContain('[ ] Fix the parser');
  });
});
