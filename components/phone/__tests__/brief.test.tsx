import { describe, expect, it } from 'vitest';
import type { FeedItem } from '@/lib/remote/types';
import { brief, commentMessage, doing, lineNumbers } from '../brief';

let made = 0;
const item = (kind: FeedItem['kind'], text: string, more: Partial<FeedItem> = {}): FeedItem => ({ id: `i${++made}`, at: 0, kind, text, ...more });

describe('the short version of a run', () => {
  it('leaves steps out, and shows a file or a check once between two things the agent said', () => {
    const items = [
      item('you', 'Do it'), item('steps', 'Read a.ts'), item('agent', 'I will change a.ts'),
      item('file', 'a.ts', { added: 1, removed: 0, detail: 'one' }), item('steps', 'Ran tests'), item('check', 'npm test', { tone: 'bad' }),
      item('file', 'b.ts', { added: 5, removed: 5 }), item('file', 'a.ts', { added: 2, removed: 1, detail: 'two' }), item('check', 'npm test', { tone: 'good' }),
      item('agent', 'Fixed'), item('file', 'a.ts', { added: 1, removed: 1 }), item('end', 'Finished.'),
    ];
    expect(brief(items).map((shown) => `${shown.kind}:${shown.text}:${shown.added ?? shown.tone ?? ''}`)).toEqual(['you:Do it:', 'agent:I will change a.ts:', 'file:a.ts:3', 'file:b.ts:5', 'check:npm test:good', 'agent:Fixed:', 'file:a.ts:1', 'end:Finished.:']);
    expect(items[3]!.added).toBe(1);
  });

  it('says what is going on now, and nothing once it has ended', () => {
    const steps = item('steps', 'Read b', { steps: [{ id: '1', label: 'Read a', state: 'running' }, { id: '2', label: 'Read b', state: 'done' }] });
    expect(doing([item('agent', 'x'), steps])).toBe('Read a');
    expect(doing([steps, item('file', 'src/deep/a.ts')])).toBe('Changing a.ts');
    expect(doing([steps, item('end', 'Finished.')])).toBeNull();
  });
});

describe('comments on lines', () => {
  it('knows which line of the file each line of the change is', () => {
    const diff = ['--- a/x', '+++ b/x', '@@ -10,3 +10,3 @@', ' same', '-old', '+new', ' after', '@@ -40 +40,2 @@', '+more'].join('\n');
    expect(lineNumbers(diff).map((at) => at?.line ?? null)).toEqual([null, null, null, 10, 11, 11, 12, null, 40]);
    expect(lineNumbers(diff)[5]).toEqual({ line: 11, text: 'new' });
  });

  it('gives the agent the place, the line and the words', () => {
    const text = commentMessage([{ path: 'a.ts', line: 3, code: '  const x = `1`;', text: 'Use a number' }, { path: 'b.ts', text: 'Too long' }]);
    expect(text).toContain("1. a.ts, line 3: `const x = '1';`\nUse a number");
    expect(text).toContain('2. b.ts\nToo long');
  });
});
