import { effortLabel, requestedEffort, type EffortLevel } from '@/lib/agent/providers/effort';
import type { ProviderId } from '@/lib/agent/providers/types';

/**
 * A run's effort, as the run context carries it. A level other than Off makes the run think (the same as the older on/off
 * switch did); Off is kept so a model with a real off switch gets it. Unset keeps the model's default.
 */
export function runEffortFor(request: { effort?: unknown; thinking?: unknown }): { thinking?: 'on'; effort?: EffortLevel } {
  const effort = requestedEffort(request);
  if (!effort) return {};
  return effort === 'off' ? { effort } : { thinking: 'on', effort };
}

/** The run.created fields for the level: the level, and the label the picker showed for it. Empty when the run keeps the default. */
export function effortPayload(request: { effort?: unknown; thinking?: unknown; providerId?: string; model?: string }): { effort?: EffortLevel; effortLabel?: string } {
  const effort = requestedEffort(request);
  if (!effort) return {};
  const provider = (request.providerId ?? 'freerouter') as ProviderId;
  return { effort, effortLabel: effortLabel(effort, provider, request.model ?? '') };
}

/** The effort a model call carries, from the run context. Not sent on a long-write turn, a turn that is thinking off, or once thinking was stopped for the run. */
export function turnEffort(
  ctx: { effort?: EffortLevel; thinking?: 'off' | 'on'; longWrite?: unknown },
  skipThinking: boolean,
): { effort?: EffortLevel } {
  if (ctx.effort === undefined || ctx.longWrite || ctx.thinking === 'off' || skipThinking) return {};
  return { effort: ctx.effort };
}

/** A helper takes the level of the run that started it, Off included. */
export function helperEffort(parent: { thinking?: 'off' | 'on'; effort?: EffortLevel }, _helper: { ownedFiles?: readonly unknown[] }): { effort?: EffortLevel } {
  return parent.effort === undefined ? {} : { effort: parent.effort };
}
