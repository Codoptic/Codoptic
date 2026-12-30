import type { ProviderAdapter } from '../types';
import { BadProviderReply } from '../types';

/**
 * Gemini picture generation is listed in the catalogue but never called: its request format is not confirmed on the
 * official page (ai.google.dev image generation guide, read 30 Dec 2026 showed an interactions endpoint that could not be
 * checked). The adapter refuses until that format is confirmed and written here.
 */
export const geminiAdapter: ProviderAdapter = {
  provider: 'gemini',
  async generate() {
    throw new BadProviderReply('Gemini pictures are not enabled: the request format is not confirmed.');
  },
};
