import { describe, expect, it, vi } from 'vitest';
import { askedFor, formatClarificationAnswers, readableAnswers } from '@/lib/code-space/clarificationAnswers';
import { storesUnchanged } from '../eventStore';
import { PageEventLog, type PageEvent } from '../pageEvents';

function log() {
  const saved: PageEvent[] = [];
  return { saved, log: new PageEventLog((event) => void saved.push(event), storesUnchanged) };
}

describe('what a page that joins later is given', () => {
  it('keeps each message whole and in its place among the other events', () => {
    const { saved, log: page } = log();
    page.note({ type: 'text_delta', delta: 'Reading ', newMessage: true });
    page.note({ type: 'text_delta', delta: 'the file.' });
    page.note({ type: 'tool_start', toolCallId: 't', tool: 'read_file', input: {} });
    page.flush();
    page.note({ type: 'text_delta', delta: 'Done.', newMessage: true });
    page.note({ type: 'plan_markdown_created', filePath: 'plan.md', content: '# Plan' });
    expect(saved.map((event) => (event.type === 'text_delta' ? event.delta : event.type))).toEqual(['Reading the file.', 'tool_start', 'Done.', 'plan_markdown_created']);
  });

  it('sends the whole message again when it grew after it was stored', () => {
    const { saved, log: page } = log();
    page.note({ type: 'text_delta', delta: 'One', newMessage: true });
    page.flush();
    page.note({ type: 'text_delta', delta: ' two' });
    page.flush();
    expect(saved).toEqual([{ type: 'text_delta', delta: 'One', whole: true }, { type: 'text_delta', delta: 'One two', whole: true }]);
  });

  it('stores a line that keeps changing now and then, always as it last was, and its end at once', () => {
    vi.useFakeTimers();
    const { saved, log: page } = log();
    const line = (id: string, title: string, status: 'running' | 'success' = 'running') => page.note({ type: 'agent_status', status: { id, title, status, phase: 'model_turn', createdAt: 0 } });
    for (let tick = 0; tick < 1_000; tick += 1) line('draft', `Preparing ${tick}`);
    line('other', 'Checking');
    vi.advanceTimersByTime(5_000);
    line('draft', 'Preparing more');
    line('draft', 'Ready', 'success');
    vi.advanceTimersByTime(60_000);
    expect(saved.map((event) => event.type === 'agent_status' && event.status.title)).toEqual(['Preparing 0', 'Checking', 'Preparing 999', 'Ready']);
    line('draft', 'Again');
    line('draft', 'Too late');
    page.end();
    vi.advanceTimersByTime(60_000);
    expect(saved).toHaveLength(5);
    vi.useRealTimers();
  });

  it('never stores a file whose text would come back changed, nor one too large to send', () => {
    const { saved, log: page } = log();
    const applied = { type: 'file_applied' as const, filePath: 'a.js', beforeContent: '', hash: 'h' };
    page.note({ ...applied, afterContent: `const k = "sk-${'a1'.repeat(12)}"` });
    page.note({ ...applied, afterContent: 'x'.repeat(1024 * 1024) });
    page.note({ ...applied, afterContent: 'const k = 1' });
    expect(saved).toHaveLength(1);
  });
});

it('names a run after the task, not after the answers to its questions', () => {
  const answers = formatClarificationAnswers([{ id: 'q', question: 'Which?', choices: ['A'] }], { q: ['A'] });
  expect(askedFor([{ role: 'user', content: 'Save quotes' }, { role: 'assistant', content: '?' }, { role: 'user', content: answers }])).toBe('Save quotes');
});

it('shows answers as the question and the choice, and leaves other messages alone', () => {
  const answers = formatClarificationAnswers([{ id: 'q', question: 'Which store?', choices: ['A'] }, { id: 'r', question: 'Name?', choices: [] }], { q: ['A'], r: ['Other: quotes.json'] });
  expect(readableAnswers(answers)).toBe('Which store?\n\n**A**\n\nName?\n\n**quotes.json**');
  expect(readableAnswers('1. Do this')).toBe('1. Do this');
});
