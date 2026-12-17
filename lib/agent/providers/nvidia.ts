import type { ProviderConfig } from './types';
import { OpenAICompatibleProvider } from './openaiCompatibleProvider';

export const NVIDIA_NIM_DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';
export const NVIDIA_NIM_DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';

/**
 * NVIDIA NIM hosted API (OpenAI Chat Completions shape). Keys rotate across
 * NVIDIA_NIM_API_KEY_1..N (and legacy NVIDIA_API_KEY). Nemotron models stream hidden
 * `reasoning_content` and spend output budget on it, so the output floor is higher.
 */
export class NvidiaProvider extends OpenAICompatibleProvider {
  id = 'nvidia' as const;

  constructor(cfg: ProviderConfig) {
    super(cfg, process.env.NVIDIA_NIM_BASE_URL?.trim() || NVIDIA_NIM_DEFAULT_BASE_URL, {
      envBase: 'NVIDIA_ENDPOINT',
      poolId: 'nvidia',
      requestTimeoutMs: 240_000,
      // Data events only. Live probes: healthy streams start in 2-8s; stalls send nothing at all.
      streamIdleTimeoutMs: 90_000,
      minOutputTokens: 2048,
    });
  }
}
