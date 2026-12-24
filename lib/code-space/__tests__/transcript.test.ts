import { describe, expect, it } from 'vitest';
import { conversationFileName, conversationMarkdown } from '../transcript';

describe('exporting a conversation', () => {
  it('keeps what was said, in order, and leaves out thinking', () => {
    const at = Date.UTC(2026, 11, 24);
    const text = conversationMarkdown('Fix  the\nlogin', [
      { id: '1', role: 'user', content: 'Fix it', createdAt: at },
      { id: '2', role: 'reasoning', content: 'hmm', createdAt: at },
      { id: '3', role: 'assistant', content: 'Fixed.', createdAt: at },
    ]);
    expect(text.startsWith('# Fix the login\n')).toBe(true);
    expect(text.indexOf('## You')).toBeLessThan(text.indexOf('## Agent'));
    expect(text).not.toContain('hmm');
  });

  it('makes a safe file name', () => {
    expect(conversationFileName('../Fix: the/login?')).toBe('fix-the-login.md');
    expect(conversationFileName('…')).toBe('conversation.md');
  });
});
