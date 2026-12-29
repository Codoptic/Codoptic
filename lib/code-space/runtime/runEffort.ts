import { requestedEffort, type EffortLevel } from '@/lib/agent/providers/effort';

/**
 * A run's effort, as the run context carries it. A level other than Off makes the run think (the same as the older on/off
 * switch did), and the level is kept so the model call and the helpers it starts can use it. Off keeps the model's default.
 */
export function runEffortFor(request: { effort?: unknown; thinking?: unknown }): { thinking?: 'on'; effort?: EffortLevel } {
  const effort = requestedEffort(request);
  if (!effort) return {};
  return effort === 'off' ? { effort } : { thinking: 'on', effort };
}
