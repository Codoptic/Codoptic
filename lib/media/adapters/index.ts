import type { MediaProvider, ProviderAdapter } from '../types';
import { freerouterAdapter } from './freerouter';
import { geminiAdapter } from './gemini';
import { localAdapter } from './local';
import { openaiAdapter } from './openai';
import { openrouterAdapter } from './openrouter';

export const ADAPTERS: Record<MediaProvider, ProviderAdapter> = {
  local: localAdapter,
  freerouter: freerouterAdapter,
  openai: openaiAdapter,
  gemini: geminiAdapter,
  openrouter: openrouterAdapter,
};
