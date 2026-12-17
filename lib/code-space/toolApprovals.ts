/**
 * Client-side view of tool calls waiting for a human decision. Pure and framework-free so the
 * reducer can be unit tested and shared by every Code Space stream handler.
 */
export interface PendingToolApproval {
  toolCallId: string;
  runId?: string;
  tool: string;
  reason: string;
  /** One-line description of what will run, e.g. "npm install left-pad" or "src/app.ts". */
  target: string;
  requestedAt: number;
}

export interface ApprovalStructuredEvent {
  type: string;
  runId?: string;
  payload?: unknown;
}

function describeTarget(tool: string, input: Record<string, unknown> | undefined): string {
  if (!input) return tool;
  const command = typeof input.command === 'string' ? input.command : '';
  const args = Array.isArray(input.args) ? input.args.filter((arg): arg is string => typeof arg === 'string') : [];
  if (command) return [command, ...args].join(' ').slice(0, 400);
  if (typeof input.path === 'string') return input.path;
  if (Array.isArray(input.edits)) {
    const paths = input.edits
      .map((edit) => (edit && typeof edit === 'object' && typeof (edit as { path?: unknown }).path === 'string' ? (edit as { path: string }).path : ''))
      .filter(Boolean);
    return [...new Set(paths)].join(', ') || tool;
  }
  if (typeof input.url === 'string') return input.url;
  if (typeof input.prompt === 'string') return input.prompt.slice(0, 200);
  return tool;
}

export function reduceToolApprovals(state: PendingToolApproval[], event: ApprovalStructuredEvent): PendingToolApproval[] {
  const payload = (event.payload ?? {}) as { toolCallId?: string; tool?: string; reason?: string; input?: Record<string, unknown> };
  switch (event.type) {
    case 'tool.approval.required': {
      if (!payload.toolCallId) return state; // propose-only notices carry no call to approve
      if (state.some((item) => item.toolCallId === payload.toolCallId)) return state;
      return [
        ...state,
        {
          toolCallId: payload.toolCallId,
          runId: event.runId,
          tool: payload.tool ?? 'tool',
          reason: payload.reason ?? 'This action needs your approval.',
          target: describeTarget(payload.tool ?? 'tool', payload.input),
          requestedAt: Date.now(),
        },
      ];
    }
    case 'tool.approved':
    case 'tool.rejected':
    case 'tool.approval.timeout':
      return payload.toolCallId ? state.filter((item) => item.toolCallId !== payload.toolCallId) : state;
    case 'run.completed':
    case 'run.failed':
    case 'run.cancelled':
      return event.runId ? state.filter((item) => item.runId !== event.runId) : [];
    default:
      return state;
  }
}
