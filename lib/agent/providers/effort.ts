import type { ProviderId } from './types';

/**
 * How hard a native run thinks: Off, Low, Medium or High. Each provider and model gets only the levels it really takes
 * (see effortChoices). A model with only an on/off switch offers Off and Medium, which is "on". Nothing is sent for a
 * level the model does not take, and a parameter a model refused once is not sent to it again (see rememberEffortRefusal).
 */
export const EFFORT_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export const EFFORT_LABELS: Record<EffortLevel, string> = { off: 'Off', low: 'Low', medium: 'Medium', high: 'High' };

/** "On" for a setting saved before levels existed, and for `/thinking on`. */
export const EFFORT_ON: EffortLevel = 'medium';

/** The four levels as picker options, in order. */
export const EFFORT_OPTIONS: ReadonlyArray<{ id: EffortLevel; label: string }> = EFFORT_LEVELS.map((id) => ({ id, label: EFFORT_LABELS[id] }));

const RANK: Record<EffortLevel, number> = { off: 0, low: 1, medium: 2, high: 3 };

export function asEffortLevel(value: unknown): EffortLevel | undefined {
  return typeof value === 'string' && (EFFORT_LEVELS as readonly string[]).includes(value) ? (value as EffortLevel) : undefined;
}

/**
 * The level a request asks for: its own `effort`, else the older on/off `thinking` (on is Medium, off is Off), else none.
 * None means nothing is said about thinking, so the model keeps its own default.
 */
export function requestedEffort(input: { effort?: unknown; thinking?: unknown }): EffortLevel | undefined {
  const own = asEffortLevel(input.effort);
  if (own) return own;
  if (typeof input.thinking === 'boolean') return input.thinking ? EFFORT_ON : 'off';
  return undefined;
}

/** The on/off value a saved setting migrates to: on is Medium, off is Off. A saved level is kept as it is. */
export function effortFromSavedThinking(thinking: boolean | undefined, saved?: unknown): EffortLevel | undefined {
  return asEffortLevel(saved) ?? (typeof thinking === 'boolean' ? (thinking ? EFFORT_ON : 'off') : undefined);
}

/** Models that have only an on/off switch for their reasoning (NVIDIA's Nemotron and Qwen4 chat templates). */
const SWITCH_ONLY = /nemotron|qwen4/i;

/** The levels this model takes, in order. An empty list means the model has no effort setting, so none is shown. */
export function effortChoices(provider: ProviderId, model: string): EffortLevel[] {
  switch (provider) {
    case 'freerouter':
      return SWITCH_ONLY.test(model) ? ['off', 'medium'] : ['off', 'low', 'medium', 'high'];
    case 'nvidia':
      return SWITCH_ONLY.test(model) ? ['off', 'medium'] : [];
    case 'local':
      // Ollama's gpt-oss reasons at a named level and cannot be switched off, so Off is not offered for it.
      return /gpt-oss/i.test(model) ? ['low', 'medium', 'high'] : ['off', 'medium'];
    case 'deepseek':
    case 'anthropic':
      return ['off', 'low', 'medium', 'high'];
    default:
      return [];
  }
}

/**
 * The level a model actually runs at: the same level when it is offered, else the nearest offered one (ties go up).
 * Off, where the model cannot be switched off, becomes its lowest level. Undefined when the model has no effort setting.
 */
export function fitEffort(level: EffortLevel | undefined, offered: readonly EffortLevel[]): EffortLevel | undefined {
  if (!level || offered.length === 0) return undefined;
  if (offered.includes(level)) return level;
  if (level === 'off') return offered[0];
  const want = RANK[level];
  return [...offered].sort((a, b) => Math.abs(RANK[a] - want) - Math.abs(RANK[b] - want) || RANK[b] - RANK[a])[0];
}

export function fitEffortFor(provider: ProviderId, model: string, level: EffortLevel | undefined): EffortLevel | undefined {
  return fitEffort(level, effortChoices(provider, model));
}

/**
 * The request fields that say which effort a model thinks at, merged into that provider's body. Undefined for Off, for a
 * level the model does not take, and for a model with only an on/off switch at Medium (the switch is sent by the provider).
 */
export function effortWire(provider: ProviderId, model: string, level: EffortLevel | undefined): Record<string, unknown> | undefined {
  const fit = fitEffortFor(provider, model, level);
  if (!fit || fit === 'off') return undefined;
  switch (provider) {
    case 'freerouter':
      return SWITCH_ONLY.test(model) ? undefined : { reasoning_effort: fit };
    case 'deepseek':
      return { reasoning_effort: fit };
    case 'anthropic':
      return { output_config: { effort: fit } };
    default:
      return undefined;
  }
}

/** Ollama's top-level `think` for a local model: a named level for gpt-oss, else on. Undefined for Off and for no setting. */
export function thinkWire(model: string, level: EffortLevel | undefined): { think: EffortLevel | true } | undefined {
  const fit = fitEffortFor('local', model, level);
  if (!fit || fit === 'off') return undefined;
  return { think: /gpt-oss/i.test(model) ? fit : true };
}

/* Parameters a model refused with a 400, kept for this process so they are not sent to it again. */
const refused = new Set<string>();
const key = (provider: ProviderId, model: string) => `${provider}\u0000${model}`;

export function effortRefusedBy(provider: ProviderId, model: string): boolean {
  return refused.has(key(provider, model));
}

export function rememberEffortRefusal(provider: ProviderId, model: string): void {
  refused.add(key(provider, model));
}

/** Tests only: forgets every refusal. */
export function forgetEffortRefusals(): void {
  refused.clear();
}
