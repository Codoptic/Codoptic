/**
 * The one decision for a call a card makes. A card may only call tools of its own server that the app itself offers
 * (visibility "app"). What the person chose for the tool then applies: Block refuses, Ask asks, Allow runs, and any call
 * that may change something asks first, whatever the choice. Fails closed: an unknown choice is Ask.
 */
export type Permission = 'allow' | 'ask' | 'block';
export type CallPlan = { plan: 'run' } | { plan: 'ask'; why: string } | { plan: 'refuse'; why: string };

export function planCardCall(input: { sameServer: boolean; appVisible: boolean; permission: Permission | string; readOnly: boolean }): CallPlan {
  if (!input.sameServer) return { plan: 'refuse', why: 'a card may only call tools of its own app' };
  if (!input.appVisible) return { plan: 'refuse', why: 'this tool is not offered to the app view' };
  if (input.permission === 'block') return { plan: 'refuse', why: 'this tool is blocked' };
  if (input.permission === 'allow' && input.readOnly) return { plan: 'run' };
  if (input.permission === 'allow') return { plan: 'ask', why: 'this tool may change something' };
  return { plan: 'ask', why: input.permission === 'ask' ? 'you chose to be asked for this tool' : 'the choice for this tool is not known' };
}
