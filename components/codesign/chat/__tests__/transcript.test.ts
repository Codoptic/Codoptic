import { describe, expect, it } from 'vitest';
import { addUserLine, applyEvent, isProblem, parseLines, type ChatEvent, type Line } from '../transcript';

describe('the design chat transcript', () => {
  it('joins streamed text into one answer, with tool lines between', () => {
    let lines: Line[] = addUserLine([], 'Make it calmer');
    for (const event of [
      { type: 'text' as const, delta: 'I will ' },
      { type: 'text' as const, delta: 'soften the accent.' },
      { type: 'tool' as const, name: 'set_tokens', ok: true, summary: 'Set 1 token' },
      { type: 'text' as const, delta: 'Done.' },
    ]) lines = applyEvent(lines, event);
    expect(lines).toEqual([
      { kind: 'user', text: 'Make it calmer' },
      { kind: 'assistant', text: 'I will soften the accent.' },
      { kind: 'tool', name: 'set_tokens', ok: true, summary: 'Set 1 token' },
      { kind: 'assistant', text: 'Done.' },
    ]);
  });

  it('puts the whole reply after the changes, in place of the words streamed while the turn ran', () => {
    let lines = addUserLine([], 'A deck');
    for (const event of [{ type: 'text', delta: 'Working' }, { type: 'tool', name: 'fill_board', ok: true, summary: 'Board Ask is on the canvas.' }, { type: 'text', delta: 'Done.' }, { type: 'reply', text: 'Done. Samples to replace: Ask: "$2m".' }] as ChatEvent[]) lines = applyEvent(lines, event);
    expect(lines.map((line) => line.kind)).toEqual(['user', 'tool', 'assistant']);
    expect(lines.at(-1)).toMatchObject({ text: 'Done. Samples to replace: Ask: "$2m".' });
  });

  it('keeps a failed tool visible as a problem', () => {
    const lines = applyEvent([], { type: 'tool', name: 'change_elements', ok: false, summary: 'There is no element gone' });
    expect(isProblem(lines[0]!)).toBe(true);
  });

  it('says plainly when the person stopped, and that nothing was saved', () => {
    const lines = applyEvent([], { type: 'done', reason: 'stopped', text: '' });
    expect(lines[0]).toMatchObject({ kind: 'notice', tone: 'info' });
    expect(lines[0]).toMatchObject({ text: expect.stringContaining('Nothing from this turn was saved') });
  });

  it('shows a save that was refused as a problem with its reason', () => {
    const lines = applyEvent([], { type: 'error', message: 'The person changed these elements while the agent worked, so nothing was saved.' });
    expect(isProblem(lines[0]!)).toBe(true);
  });

  it('keeps a whole line that arrives in two pieces, and drops one that is not JSON', () => {
    const first = parseLines('', '{"type":"text","delta":"Hi"}\n{"type":"te');
    expect(first.events).toEqual([{ type: 'text', delta: 'Hi' }]);
    const second = parseLines(first.rest, 'xt","delta":" there"}\nnot json\n');
    expect(second.events).toEqual([{ type: 'text', delta: ' there' }]);
    expect(second.rest).toBe('');
  });
});

describe('a turn that cannot run without a model', () => {
  it('shows the words with a way to Settings, and says nothing more', () => {
    const lines = applyEvent([], { type: 'done', reason: 'error', text: '', message: 'Codesign needs a model to answer. Add one in Settings.', code: 'no_model' });
    expect(lines).toEqual([
      { kind: 'notice', tone: 'error', text: 'Codesign needs a model to answer. Add one in Settings.', action: { label: 'Open Settings', href: '/settings#models' } },
    ]);
  });

  it('leaves other failures as they were', () => {
    const lines = applyEvent([], { type: 'done', reason: 'error', text: '', message: 'Something else.' });
    expect(lines).toEqual([{ kind: 'notice', tone: 'error', text: 'Something else.' }]);
  });
});
