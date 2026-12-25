import type { ProviderId } from './types';

/**
 * Whether the model can take a picture in a tool result. A wrong "yes" makes the provider reject the whole request,
 * so this answers yes only for model families known to take images, and no for everything else; the caller then
 * describes the file in words instead. Other gateway aliases that route to text models are a no.
 * CODE_SPACE_IMAGE_INPUT=on|off settles it for a deployment that knows better.
 */
const VISION_MODEL = /(vision|\bvl\b|-vl-|-vl$|llava|pixtral|gemini|claude|gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|\bo[134]\b(?!-mini)|llama-?3\.2-(?:11|90)b|llama-?4|qwen.*vl|gemma-?3|mistral-(?:small|medium|large)-(?:3|latest)|internvl|phi-?[34].*vision|grok-.*(?:vision|4))/i;

/** What a local server said about a model, which beats guessing from its name. */
const reported = new Map<string, boolean>();

export function setModelImageInput(model: string, accepts: boolean): void {
  reported.set(model.trim(), accepts);
}

export function modelAcceptsImages(providerId: ProviderId, model: string, env: Record<string, string | undefined> = process.env): boolean {
  const flag = (env.CODE_SPACE_IMAGE_INPUT ?? '').trim().toLowerCase();
  if (['on', '1', 'true', 'yes'].includes(flag)) return true;
  if (['off', '0', 'false', 'no'].includes(flag)) return false;
  const name = model.trim();
  if (!name) return false;
  if (providerId === 'anthropic' || providerId === 'gemini') return true;
  // FreeRouter's text aliases send a request with pictures to a model that reads them (freeRouterModelLadder).
  if (providerId === 'freerouter' && /^fr-(?:code|quality|auto)$/.test(name)) return true;
  if (providerId === 'local') return reported.get(name) ?? VISION_MODEL.test(name);
  return VISION_MODEL.test(name);
}
