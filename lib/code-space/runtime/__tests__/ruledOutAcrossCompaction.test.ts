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
    call('1', 'edit_file', { edits: [{ path: 'src/parse.ts', search: 'a', replace: 'b', reason: 'match nested quotes with a regex' }] }),
    result('1', 'applied'),
    call('2', 'run_command', { command: 'npm test' }),
    result('2', '# fail 1'),
    call('3', 'run_command', { command: 'git checkout -- src/parse.ts' }),
    result('3', ''),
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
    expect(afterFirst).toContain('match nested quotes with a regex');
    expect(afterFirst).toContain('reported failing tests');

    const thread = [...first, ...filler(5), ...filler(6), ...filler(7), ...filler(8)];
    const second = compactOnce(thread);
    const afterSecond = second.map((message) => message.content).join('\n');
    expect(afterSecond).toContain('match nested quotes with a regex');
    expect(afterSecond).toContain('reported failing tests');
  });

  it('takes an approach stated in the run\'s own words, without a restore', () => {
    const thread: ChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Fix the parser so nested quotes parse.' },
      { role: 'assistant', content: 'Checking the options.\nRuled out: a tokenizer that splits on quotes because it loses the nesting.' },
      { role: 'assistant', content: 'Next I will read the parser.' },
      ...filler(1),
      ...filler(2),
      ...filler(3),
      ...filler(4),
    ];
    expect(latestRuledOut(thread)).toEqual([{ approach: 'a tokenizer that splits on quotes', reason: 'it loses the nesting' }]);
  });

  it('keeps a dropped approach when a different edit to the same file passes', () => {
    const thread = [
      ...runWithDroppedApproach().slice(0, 8),
      call('9', 'edit_file', { edits: [{ path: 'src/parse.ts', search: 'x', replace: 'y', reason: 'tokenize the quotes first' }] }),
      result('9', 'applied'),
      call('10', 'run_command', { command: 'npm test' }),
      result('10', 'ok'),
      ...filler(1),
      ...filler(2),
    ];
    expect(latestRuledOut(thread).map((item) => item.approach)).toContain('match nested quotes with a regex');
  });

  it('drops an approach when its own reason comes back and a check then passes', () => {
    const thread = [
      ...runWithDroppedApproach().slice(0, 8),
      call('9', 'edit_file', { edits: [{ path: 'src/parse.ts', search: 'x', replace: 'y', reason: 'match nested quotes with a regex' }] }),
      result('9', 'applied'),
      call('10', 'run_command', { command: 'npm test' }),
      result('10', 'ok'),
      ...filler(1),
      ...filler(2),
    ];
    expect(latestRuledOut(thread)).toEqual([]);
  });

  it('keeps the approach when the returning edit fails its check', () => {
    const thread = [
      ...runWithDroppedApproach().slice(0, 8),
      call('9', 'edit_file', { edits: [{ path: 'src/parse.ts', search: 'x', replace: 'y', reason: 'match nested quotes with a regex' }] }),
      result('9', 'applied'),
      call('10', 'run_command', { command: 'npm test' }),
      result('10', '# fail 1'),
      ...filler(1),
      ...filler(2),
    ];
    expect(latestRuledOut(thread).map((item) => item.approach)).toContain('match nested quotes with a regex');
  });

  it('names only the edit a git checkout of one file undid', () => {
    const edit = (id: string, file: string, reason: string) => [call(id, 'edit_file', { edits: [{ path: file, search: 'a', replace: 'b', reason }] }), result(id, 'applied')];
    const thread: ChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Fix it.' },
      ...edit('1', 'src/a.ts', 'rename the token helper'),
      ...edit('2', 'src/b.ts', 'cache the parsed tree'),
      ...edit('3', 'src/c.ts', 'add the null guard'),
      call('4', 'run_command', { command: 'npm test' }),
      result('4', '# fail 1'),
      call('5', 'run_command', { command: 'git checkout -- src/b.ts' }),
      result('5', ''),
      ...filler(1),
      ...filler(2),
    ];
    expect(latestRuledOut(thread).map((item) => item.approach)).toEqual(['cache the parsed tree']);
  });

  it('names nothing for a restore_checkpoint, since its edit cannot be told from the thread', () => {
    const thread: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix it.' }];
    for (let n = 1; n <= 10; n += 1) {
      thread.push(call(`g${n}`, 'edit_file', { edits: [{ path: `src/good${n}.ts`, search: 'a', replace: 'b', reason: `good change ${n}` }] }), result(`g${n}`, 'applied'));
    }
    thread.push(call('bad', 'edit_file', { edits: [{ path: 'src/bad.ts', search: 'a', replace: 'b', reason: 'the bad change' }] }), result('bad', 'applied'));
    thread.push(call('cp', 'restore_checkpoint', { checkpointRef: 'checkpoint:1:x', reason: 'the bad change broke the build' }), result('cp', 'Restored 1 file(s)'));
    thread.push(...filler(1), ...filler(2));
    expect(latestRuledOut(thread)).toEqual([]);
  });

  it('names nothing for a line that says there is nothing ruled out', () => {
    const thread: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix it.' }, { role: 'assistant', content: 'Ruled out: nothing yet - still checking both' }, ...filler(1), ...filler(2)];
    expect(latestRuledOut(thread)).toEqual([]);
  });

  it('gives nothing for ordinary prose that uses the same words', () => {
    const sentences = [
      'I have ruled out a network problem, so the cause is in the parser.',
      'This removes dead end routes from the map.',
      "The test won't work because the fixture is missing, so I am adding the fixture now.",
      'Using a regex approach failed: nested quotes are not matched',
      'I tried the cache first but it made things slower, so I went back.',
      'The dead end is a known issue in the vendor library.',
      'Ruled out the cache because it was slow, then read the parser.',
      'I will not work on the docs today because the build is red.',
      'Nothing has been ruled out yet.',
      'The build output is in dist because the script writes it there.',
    ];
    for (const sentence of sentences) {
      const thread: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix it.' }, { role: 'assistant', content: sentence }, ...filler(1), ...filler(2)];
      expect(latestRuledOut(thread), sentence).toEqual([]);
    }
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
