import { type ToolCall } from '@/lib/agent/providers';
import { formatAutonomyBlockedToolMessage } from '../autonomyPolicy';
import { git } from './readTools';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { str } from './shared';
import type { ToolHost } from './host';

export async function gitCommit(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const message = str(call.input.message);
  if (!message) return { content: 'git_commit requires message.', isError: true };
  const decision = host.decide('run_command', ctx.autonomy);
  if (decision.permission === 'blocked')
    return {
      refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval',
      content: formatAutonomyBlockedToolMessage('git_commit', ctx.autonomy, decision.reason),
      isError: true,
    };
  if (decision.permission === 'approval_required') {
    const parked = await host.parkApproval(call, ctx, 'git_commit', decision.reason);
    if (parked) return parked;
  }
  const staged = await git(host, ['add', '-A'], ctx, { requireRepo: true });
  if (staged.isError) return staged;
  return git(host, ['commit', '-m', message], ctx, { requireRepo: true });
}

export async function createPullRequest(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const decision = host.decide('run_command', ctx.autonomy);
  if (decision.permission === 'blocked')
    return {
      refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval',
      content: formatAutonomyBlockedToolMessage(
        'create_pull_request',
        ctx.autonomy,
        decision.reason,
      ),
      isError: true,
    };
  // Publishing is high risk (spec: approval gated). Only full access skips the question; every other level
  // needs the user to approve this exact call, and that approval is what authorises the push below.
  if (ctx.autonomy !== 'full_access_local' || decision.permission === 'approval_required') {
    const parked = await host.parkApproval(
      call,
      ctx,
      'create_pull_request',
      decision.permission === 'approval_required' ? decision.reason : 'Pushing the branch and opening a pull request publishes your work.',
    );
    if (parked) return parked;
  }
  return git(host, ['push', '-u', 'origin', 'HEAD'], ctx, { allowRisky: true, requireRepo: true }).then(async (push) => {
    if (push.isError) return push;
    const title = str(call.input.title);
    const body = str(call.input.body);
    return ctx.terminal
      .run(
        {
          kind: 'shell',
          command: 'gh',
          args: ['pr', 'create', '--title', title, '--body', body || title],
          cwd: ctx.root,
          reason: 'Create pull request.',
          timeoutMs: 60_000,
        },
        ctx.root,
        ctx.signal,
      )
      .then((result) => ({
        content: result.output || 'gh pr create completed.',
        // 'skipped' means the command never ran (blocked, needs approval, cancelled): not a success.
        isError: result.status !== 'passed',
      }));
  });
}
