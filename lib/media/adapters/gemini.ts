import type { ProviderAdapter } from '../types';
import { BadProviderReply } from '../types';

/**
 * Gemini picture generation is listed in the catalogue but never called. Read 30 Dec 2026 on aistudio.google.com/docs/image-generation
 * (the page ai.google.dev redirects to): the examples use the Interactions API (POST
 * https://generativelanguage.googleapis.com/v1beta/interactions) rather than generateContent, and the picture path was cut off
 * in the read. The request format is not confirmed, so this adapter stays off until it is.
 */
export const geminiAdapter: ProviderAdapter = {
  provider: 'gemini',
  async generate() {
    throw new BadProviderReply('Gemini pictures are not enabled: the request format is not confirmed.');
  },
};
