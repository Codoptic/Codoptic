import { describe, expect, it } from 'vitest';
import { buildCodeSystemPrompt } from '../codeAgentLoop';

describe('prompt rules that keep a long session lean', () => {
  const prompt = buildCodeSystemPrompt('demo', []);
  it('keeps the todo list for work of more than three steps only', () => {
    expect(prompt).toMatch(/more than three steps[^\n]*todo_write/i);
  });
  it('tells the model to stop after a passing check on a small change instead of re-reading', () => {
    expect(prompt).toMatch(/passes[^\n]*do not re-read/i);
  });
});
