import { parseMcpToolName } from '../mcpRuntime';
import type { CodeAgentContext, ToolExecutionResult } from '../tools/context';

/** The code the manager gives a server whose sign-in ended. */
export const SIGN_IN_CODE = 'mcp_sign_in_required';

/**
 * When an app on the person's list needs its sign-in again, the result is one line that says not to retry, and the chat shows one
 * "Sign in again" button. A project server keeps its own text. The run is not retried: the gate refuses this app's calls after this.
 */
export async function signInAfterCall(ctx: CodeAgentContext, name: string, result: ToolExecutionResult): Promise<ToolExecutionResult> {
  const server = parseMcpToolName(name)?.server;
  if (!server || !ctx.appRun?.isApp(server)) return result;
  const ended = ctx.mcp?.startFailures().some((failure) => failure.server === server && failure.code === SIGN_IN_CODE) ?? false;
  if (!ended) return result;
  await ctx.emit({
    type: 'agent_status',
    status: {
      id: `status:${ctx.runId}:app-sign-in:${server}`,
      title: `${server} needs you to sign in again`,
      detail: 'Its tools are paused for this run. Sign in on the Plugins page.',
      status: 'warning',
      createdAt: Date.now(),
      action: { label: 'Sign in again', href: `/plugins?app=${encodeURIComponent(server)}` },
    },
  });
  return {
    content: `${server} needs you to sign in again, so ${name} did not run. Do not retry it in this run; go on without it.`,
    isError: true,
    recoverable: false,
  };
}
