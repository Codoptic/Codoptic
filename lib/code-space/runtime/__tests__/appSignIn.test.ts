import { describe, expect, it } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { CodeAgentContext, ToolExecutionResult } from '../tools/context';
import { signInAfterCall } from '../mcp/appNotices';

function fakeCtx(failures: Array<{ server: string; reason: string; code: string }>, apps = ['neon']) {
  const events: AgentSSEEvent[] = [];
  const ctx = {
    runId: 'run-1',
    appRun: { isApp: (server: string) => apps.includes(server) },
    mcp: { startFailures: () => failures },
    emit: (event: AgentSSEEvent) => void events.push(event),
  } as unknown as CodeAgentContext;
  return { ctx, events };
}

const notice: ToolExecutionResult = { content: 'MCP server "neon" needs sign-in. Its tools are not offered until the person signs in.', isError: true, recoverable: true };

describe('an app whose sign-in ended (expired sign-in)', () => {
  it('says so in one line, offers one Sign in again button, and does not ask to retry', async () => {
    const { ctx, events } = fakeCtx([{ server: 'neon', reason: 'needs sign-in', code: 'mcp_sign_in_required' }]);
    const result = await signInAfterCall(ctx, 'mcp__neon__list_slow_queries', notice);
    expect(result.content.split('\n')).toHaveLength(1);
    expect(result.content).toContain('sign in again');
    expect(result.content).toContain('Do not retry');
    expect(result.recoverable).toBe(false);
    const card = events.find((event) => event.type === 'agent_status');
    expect(card).toBeTruthy();
    if (card?.type !== 'agent_status') throw new Error('no card');
    expect(card.status.action).toEqual({ label: 'Sign in again', href: '/plugins?app=neon' });
  });

  it('leaves a result alone when the server did not ask for sign-in', async () => {
    const { ctx, events } = fakeCtx([{ server: 'neon', reason: 'failed', code: 'mcp_server_crashed' }]);
    const result = await signInAfterCall(ctx, 'mcp__neon__list_slow_queries', notice);
    expect(result).toBe(notice);
    expect(events).toHaveLength(0);
  });

  it('does not show a button for a project server, which keeps its own text', async () => {
    const { ctx, events } = fakeCtx([{ server: 'docs', reason: 'needs sign-in', code: 'mcp_sign_in_required' }], ['neon']);
    const result = await signInAfterCall(ctx, 'mcp__docs__x', notice);
    expect(result).toBe(notice);
    expect(events).toHaveLength(0);
  });
});
