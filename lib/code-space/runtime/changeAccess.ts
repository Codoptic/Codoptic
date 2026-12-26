import { answerToolCall } from './answerToolCall';
import { accessState, setFullAccess, type AccessState } from './fullAccess';
import { listEveryParkedToolCall } from './pendingToolApproval';

/** Turns Full access on or off. On also says yes to what is waiting now, so nobody has to answer what they just stopped being asked. */
export async function changeAccess(full: boolean): Promise<AccessState & { possible: boolean; released: number }> {
  setFullAccess(full);
  let released = 0;
  if (accessState().full) {
    for (const call of listEveryParkedToolCall()) {
      // Something only macOS can allow, or only the person can do, is not a permission Codoptic can give.
      if (call.setup || call.yours) continue;
      const answer = await answerToolCall(call.toolCallId, { decision: 'approved', scope: 'once' }).catch(() => null);
      if (answer?.status === 200) released += 1;
    }
  }
  return { ...accessState(), released };
}
