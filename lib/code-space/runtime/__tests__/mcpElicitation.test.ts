import { describe, expect, it } from 'vitest';
import { answerElicitation } from '../mcp/elicitation';

// M2: a form question from a server never takes a password, token or code. Other questions are declined until an answer card exists.

describe('form questions from a server', () => {
  it('refuses a question that asks for a password, token or key, whatever its field is called', () => {
    expect(answerElicitation({ message: 'Log in', requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } })).toMatchObject({ action: 'decline' });
    expect(answerElicitation({ requestedSchema: { properties: { api_key: { type: 'string' } } } }).reason).toMatch(/refused/);
    expect(answerElicitation({ requestedSchema: { properties: { code: { type: 'string', format: 'password' } } } }).reason).toMatch(/refused/);
    expect(answerElicitation({ requestedSchema: { properties: { otp: { type: 'string' } } } }).reason).toMatch(/refused/);
  });

  it('declines an ordinary question, saying this build cannot answer it yet', () => {
    const outcome = answerElicitation({ message: 'Which folder?', requestedSchema: { properties: { folder: { type: 'string' } } } });
    expect(outcome.action).toBe('decline');
    expect(outcome.reason).toMatch(/cannot answer/);
  });

  it('never fills in content', () => {
    expect(answerElicitation({ requestedSchema: { properties: { a: { type: 'string' } } } })).not.toHaveProperty('content');
  });
});
