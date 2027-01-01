import { requestText } from '../requestText';
import { answeredInCodoptic } from '../approvalKinds';
import { listParkedToolCalls } from './pendingToolApproval';

/**
 * The tool calls of one live run that wait for a person's decision, as the board and a single run's route show them. Kept in
 * one place so a terminal reads the same fields from either route.
 */
export function approvalViewsOf(runId: string) {
  return listParkedToolCalls(runId).map((call) => ({
    id: call.toolCallId,
    tool: call.name,
    input: requestText(call.input).slice(0, 4_000),
    forRun: call.grant ? ('site' as const) : call.everyTime ? ('no' as const) : ('action' as const),
    atMac: Boolean(call.setup),
    /** Trust and MCP server questions: answered in Codoptic, so a terminal or editor can only decline them (V4 point 2). */
    inCodoptic: answeredInCodoptic(call.name),
  }));
}
