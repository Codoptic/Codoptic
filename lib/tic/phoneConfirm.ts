/** Which of Tic's actions a phone confirms with its passkey: those that spend, delete or widen what Tic may reach. */
import type { TicAction } from './api';
import { readSettings } from './settings';
import { readState } from './store';

export async function needsPasskey(action: TicAction): Promise<boolean> {
  // Removing a Tic throws away its memory and conversation.
  if (action.do === 'removeTic') return true;
  // A rule that lets Tic act without asking widens what it may do, so the phone confirms it.
  if (action.do === 'policy.add') return action.effect === 'allow';
  if (action.do === 'answer') {
    if (!action.yes) return false;
    if (action.remember) return true;
    const approval = (await readState(action.tic)).approvals.find((item) => item.id === action.approval);
    return approval?.kind === 'buy' || approval?.kind === 'delete' || approval?.kind === 'share';
  }
  if (action.do === 'settings') {
    const now = await readSettings(action.tic);
    const opens = (['apple', 'mac'] as const).some((source) => action.change[source]?.on && !now[source]?.on);
    const rewired = (['telegram', 'slack', 'whatsapp', 'email', 'google'] as const).some((source) => action.change[source as keyof typeof action.change] !== undefined);
    return opens || rewired || (action.change.localEndpoint !== undefined && action.change.localEndpoint !== now.localEndpoint);
  }
  return false;
}
