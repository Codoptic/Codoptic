import { describe, expect, it, vi } from 'vitest';
import { appleTools } from '../connectors/apple';
import { googleTools } from '../connectors/google';
import type { TicTool, ToolContext } from '../tool';

const ctx = {} as ToolContext;
const named = (tools: TicTool[], name: string): TicTool => tools.find((tool) => tool.spec.name === name) as TicTool;

describe('a send that certainly did not leave gives its count back', () => {
  it('gmail_send refuses a bad address before any request, and says so', async () => {
    const fetch = vi.fn(async () => { throw new Error('should not be called'); });
    const outcome = await named(googleTools(true, { fetch: fetch as never, secrets: undefined as never }), 'gmail_send').run({ to: ['ann@example.com\r\nBcc: x@example.com'], subject: 'Hi', body: 'x' }, ctx);
    expect(outcome).toMatchObject({ failed: true, notSent: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gmail_send with no sign-in is certainly not sent', async () => {
    const fetch = vi.fn(async () => { throw new Error('should not be called'); });
    const outcome = await named(googleTools(true, { fetch: fetch as never, secrets: { get: async () => null, set: async () => undefined, remove: async () => undefined } as never }), 'gmail_send').run({ to: ['ann@example.com'], subject: 'Hi', body: 'x' }, ctx);
    expect(outcome).toMatchObject({ failed: true, notSent: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('mail_send refuses a bad address before Mail is asked', async () => {
    const runner = vi.fn(async () => 'ok');
    const outcome = await named(appleTools(true, runner as never), 'mail_send').run({ to: ['not an address'], subject: 'Hi', body: 'x' }, ctx);
    expect(outcome).toMatchObject({ failed: true, notSent: true });
    expect(runner).not.toHaveBeenCalled();
  });

  it('an error the connector cannot place keeps the count (no notSent flag)', async () => {
    const runner = vi.fn(async () => { throw new Error('Mail did not answer'); });
    const outcome = await named(appleTools(true, runner as never), 'mail_send').run({ to: ['ann@example.com'], subject: 'Hi', body: 'x' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.notSent).toBeUndefined();
  });
});
