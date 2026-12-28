/** Which of Tic's actions a phone confirms with its passkey: those that spend, delete or widen what Tic may reach. */
import type { TicAction } from './api';
import { readSettings } from './settings';
import { readState } from './store';

export async function needsPasskey(action: TicAction): Promise<boolean> {
  if (action.do === 'answer') {
    if (!action.yes) return false;
    if (action.remember) return true;
    const approval = (await readState(action.tic)).approvals.find((item) => item.id === action.approval);
    return approval?.kind === 'buy' || approval?.kind === 'delete' || approval?.kind === 'share';
  }
  if (action.do === 'settings') {
    const now = await readSettings(action.tic);
    const opens = (['apple', 'google', 'email', 'telegram', 'mac'] as const).some((source) => action.change[source]?.on && !now[source]?.on);
    return opens || (action.change.localEndpoint !== undefined && action.change.localEndpoint !== now.localEndpoint);
  }
  return false;
}
