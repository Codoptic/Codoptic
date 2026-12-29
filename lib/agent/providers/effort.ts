import type { ProviderId } from './types';

/**
 * How hard a native run thinks: Off, Low, Medium or High. Each provider and model gets only the levels it really takes
 * (effortChoices). Off is a real off only where the model has a switch for it; elsewhere the first level is "Default": the
 * model decides, and nothing is sent. A parameter a model refused once is not sent to it again (rememberEffortRefusal).
 */
export const EFFORT_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export const EFFORT_LABELS: Record<EffortLevel, string> = { off: 'Off', low: 'Low', medium: 'Medium', high: 'High' };

/** "On" for a setting saved before levels existed, and for `/thinking on`. */
export const EFFORT_ON: EffortLevel = 'medium';

/** The four levels as picker options, in order. The Off label depends on the model: see effortLabel. */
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

/* Model families. Each names the parameter its docs give (read 29 Dec 2026); a family not named here takes no setting. */

/** Models with only an on/off switch for their reasoning (NVIDIA's Nemotron and Qwen4 chat templates, FreeRouter's copies). */
const SWITCH_ONLY = /nemotron|qwen4/i;
/** Ollama's gpt-oss reasons at a named level and cannot be switched off. */
const GPT_OSS = /gpt-oss/i;
/** OpenAI GPT-5 and GPT-6 families: reasoning_effort low, medium, high (the docs' "none" is refused by some of them). */
const OPENAI_EFFORT = /^gpt-(5|6)/i;
/** OpenRouter's reasoning.effort is named for OpenAI reasoning models and Grok. */
const OPENROUTER_EFFORT = /^(openai\/(o\d|gpt-5|gpt-6)|x-ai\/grok|grok)/i;
/** Grok 4.3 takes low, medium and none; 4.5 and later take low, medium and high (not none). */
const GROK_43 = /grok-4\.3/i;
const GROK_LATE = /grok-4\.[5-9]/i;
/** Mistral Small 4 and Medium 3.5 take high or none; Large 4 takes low, medium and high. */
const MISTRAL_HIGH_OR_NONE = /mistral-(small|medium)/i;
const MISTRAL_LARGE = /mistral-large-4/i;
/** Anthropic takes thinking disabled only on Haiku 5.5 (the docs: disabled at high effort or below). */
const ANTHROPIC_OFF = /^claude-haiku-5-5/i;

/** Whether the model has a real switch that turns its thinking off. Otherwise Off is shown as "Default". */
export function hasOffSwitch(provider: ProviderId, model: string): boolean {
  switch (provider) {
    case 'freerouter':
    case 'nvidia':
      return SWITCH_ONLY.test(model);
    case 'local':
      // Ollama's gpt-oss cannot be switched off; other local models take the local setting, which is the switch.
      return !GPT_OSS.test(model);
    case 'deepseek':
      return true;
    case 'anthropic':
      return ANTHROPIC_OFF.test(model);
    case 'mistral':
      return MISTRAL_HIGH_OR_NONE.test(model);
    case 'grok':
      return GROK_43.test(model);
    default:
      return false;
  }
}

/** "Off" where a switch turns thinking off, else "Default": the model decides, and nothing is sent for it. */
export function effortOffLabel(provider: ProviderId, model: string): 'Off' | 'Default' {
  return hasOffSwitch(provider, model) ? 'Off' : 'Default';
}

/** The label for a level in this model's picker. */
export function effortLabel(level: EffortLevel, provider: ProviderId, model: string): string {
  return level === 'off' ? effortOffLabel(provider, model) : EFFORT_LABELS[level];
}

/** The levels this model takes, in order. An empty list means the model has no effort setting, so none is shown. */
export function effortChoices(provider: ProviderId, model: string): EffortLevel[] {
  const four: EffortLevel[] = ['off', 'low', 'medium', 'high'];
  switch (provider) {
    case 'freerouter':
      return SWITCH_ONLY.test(model) ? ['off', 'medium'] : four;
    case 'nvidia':
      return SWITCH_ONLY.test(model) ? ['off', 'medium'] : [];
    case 'local':
      // Ollama's gpt-oss takes a named level; other models are on or off.
      return GPT_OSS.test(model) ? four : ['off', 'medium'];
    case 'deepseek':
    case 'anthropic':
      return four;
    case 'openai':
      return OPENAI_EFFORT.test(model) ? four : [];
    case 'openrouter':
      return OPENROUTER_EFFORT.test(model) ? four : [];
    case 'grok':
      return GROK_43.test(model) ? ['off', 'low', 'medium'] : GROK_LATE.test(model) ? four : [];
    case 'mistral':
      return MISTRAL_HIGH_OR_NONE.test(model) ? ['off', 'high'] : MISTRAL_LARGE.test(model) ? four : [];
    default:
      // Gemini is left out: its docs name thinking_level on another API surface, not one it could confirm here.
      return [];
  }
}

/**
 * The level a model actually runs at: the same level when it is offered, else the nearest offered level above or below
 * Off (ties go up). Off stays Off when offered, else it is Default and nothing is sent. Undefined when there is no setting.
 */
export function fitEffort(level: EffortLevel | undefined, offered: readonly EffortLevel[]): EffortLevel | undefined {
  if (!level || offered.length === 0) return undefined;
  if (offered.includes(level)) return level;
  if (level === 'off') return undefined;
  const levels = offered.filter((item) => item !== 'off');
  if (levels.length === 0) return undefined;
  const want = RANK[level];
  return [...levels].sort((a, b) => Math.abs(RANK[a] - want) - Math.abs(RANK[b] - want) || RANK[b] - RANK[a])[0];
}

export function fitEffortFor(provider: ProviderId, model: string, level: EffortLevel | undefined): EffortLevel | undefined {
  return fitEffort(level, effortChoices(provider, model));
}

/** Sent for Off where the model has a real off switch; nothing otherwise (switch models get theirs from the provider). */
function offWire(provider: ProviderId, model: string): Record<string, unknown> | undefined {
  if (!hasOffSwitch(provider, model)) return undefined;
  switch (provider) {
    case 'deepseek':
    case 'anthropic':
      return { thinking: { type: 'disabled' } };
    case 'mistral':
    case 'grok':
      return { reasoning_effort: 'none' };
    default:
      return undefined;
  }
}

/**
 * The request fields that say which effort a model thinks at, merged into that provider's body. Off gives its real off
 * (offWire) where there is one. Undefined for a level the model does not take, and for a model with only an on/off switch at
 * Medium (the provider sends that switch).
 */
export function effortWire(provider: ProviderId, model: string, level: EffortLevel | undefined): Record<string, unknown> | undefined {
  if (level === 'off') return offWire(provider, model);
  const fit = fitEffortFor(provider, model, level);
  if (!fit || fit === 'off') return undefined;
  switch (provider) {
    case 'freerouter':
      return SWITCH_ONLY.test(model) ? undefined : { reasoning_effort: fit };
    case 'deepseek':
    case 'openai':
    case 'grok':
    case 'mistral':
      return { reasoning_effort: fit };
    case 'openrouter':
      return { reasoning: { effort: fit } };
    case 'anthropic':
      return { output_config: { effort: fit } };
    default:
      return undefined;
  }
}

/**
 * The fields for one request. Undefined when no level was set. A turn that is thinking off (a silent retry, a writer's
 * reply) sends no level, but Off still sends its own switch.
 */
export function effortFieldsFor(
  provider: ProviderId,
  model: string,
  input: { effort?: EffortLevel; thinkingOff?: boolean },
): Record<string, unknown> | undefined {
  if (input.effort === undefined) return undefined;
  if (input.effort === 'off') return effortWire(provider, model, 'off');
  if (input.thinkingOff) return undefined;
  return effortWire(provider, model, input.effort);
}

/** Ollama's top-level `think` for a local model: a named level for gpt-oss, else on. Undefined for Off and for no setting. */
export function thinkWire(model: string, level: EffortLevel | undefined): { think: EffortLevel | true } | undefined {
  const fit = fitEffortFor('local', model, level);
  if (!fit || fit === 'off') return undefined;
  return { think: GPT_OSS.test(model) ? fit : true };
}

/* Parameters a model refused with a 400, kept for this process. Off and levels are kept apart: a model that refuses one
   form of the setting may take the other. */
export type EffortRefusalKind = 'level' | 'off';
const refused = new Set<string>();
const key = (provider: ProviderId, model: string, kind: EffortRefusalKind) => `${provider}\u0000${model}\u0000${kind}`;

export function effortRefusalKind(level: EffortLevel): EffortRefusalKind {
  return level === 'off' ? 'off' : 'level';
}

export function effortRefusedBy(provider: ProviderId, model: string, kind: EffortRefusalKind): boolean {
  return refused.has(key(provider, model, kind));
}

export function rememberEffortRefusal(provider: ProviderId, model: string, kind: EffortRefusalKind): void {
  refused.add(key(provider, model, kind));
}

/** Tests only: forgets every refusal. */
export function forgetEffortRefusals(): void {
  refused.clear();
}
