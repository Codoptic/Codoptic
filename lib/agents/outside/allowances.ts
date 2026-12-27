import { processShared } from '@/lib/processShared';
import type { Allowance, OutsideAgentId } from './types';

/** The newest allowance each agent has reported, for Settings and the run's header. In memory: a program tells it again when it runs. */
const known = processShared('outside.allowances', () => new Map<OutsideAgentId, Allowance>());

export function noteAllowance(agent: OutsideAgentId, allowance: Allowance): void {
  const before = known.get(agent);
  if (!before || allowance.readAt >= before.readAt) known.set(agent, { ...before, ...allowance });
}

export const knownAllowance = (agent: OutsideAgentId): Allowance | undefined => known.get(agent);
