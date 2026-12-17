import { z } from 'zod';
import type { ProviderId } from './types';

/** Every provider id, FreeRouter (the default gateway) first. Single source for route schemas. */
export const PROVIDER_IDS = [
  'freerouter',
  'openai',
  'anthropic',
  'gemini',
  'foundry',
  'grok',
  'local',
  'mistral',
  'deepseek',
  'nvidia',
  'openrouter',
] as const satisfies readonly ProviderId[];

export const REMOTE_PROVIDER_IDS = PROVIDER_IDS.filter((id) => id !== 'local') as Exclude<ProviderId, 'local'>[];

export const ProviderIdSchema = z.enum(PROVIDER_IDS);
export const RemoteProviderIdSchema = z.enum(REMOTE_PROVIDER_IDS as [Exclude<ProviderId, 'local'>, ...Exclude<ProviderId, 'local'>[]]);
