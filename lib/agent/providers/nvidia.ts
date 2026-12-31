import type { ChatWithToolsParams, ChatWithToolsStreamEvent, ProviderConfig } from './types';
import { OpenAICompatibleProvider } from './openaiCompatibleProvider';
import type { RetryBudget } from './requestBudget';

export const NVIDIA_NIM_DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';
/**
 * Nemotron 3 Ultra 550B (1M context, 65k output) is the primary, as in Prophet's measured NIM ranking. Its NIM
 * deployment goes down at times (404 "Function ... Not found" or DEGRADED on every key, 20 and 22 Dec 2026); the key
 * pool then skips it for a few minutes and the ladder below answers instead of the run failing.
 */
export const NVIDIA_NIM_DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';

/**
 * Prophet's ranked NIM chat ladder (NIM.md, measured Dec 2026): Ultra, then Super VL (1M context, 131k output), then
 * Nano Omni reasoning (256k), then Lightning (fast). NVIDIA_NIM_MODEL_LADDER (comma list) replaces it.
 */
export const NVIDIA_NIM_MODEL_LADDER = [
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
];

export function nimModelLadder(model: string, env: Record<string, string | undefined> = process.env): string[] {
  const configured = env.NVIDIA_NIM_MODEL_LADDER?.split(',').map((m) => m.trim()).filter(Boolean);
  const ladder = configured?.length ? configured : NVIDIA_NIM_MODEL_LADDER;
  // A model off the ladder (a pinned or vision model) is tried first, then the ladder.
  return [model, ...ladder];
}

/**
 * NVIDIA NIM hosted API (OpenAI Chat Completions shape). Keys rotate across
 * NVIDIA_NIM_API_KEY_1..N (and legacy NVIDIA_API_KEY). Nemotron models stream hidden
 * `reasoning_content` and spend output budget on it, so the output floor is higher.
 */
export class NvidiaProvider extends OpenAICompatibleProvider {
  id = 'nvidia' as const;

  /** exact: the named model only, with another route behind it (FreeRouterProvider asks here first for NVIDIA's models). */
  constructor(cfg: ProviderConfig, opts: { exact?: boolean } = {}) {
    super(cfg, process.env.NVIDIA_NIM_BASE_URL?.trim() || NVIDIA_NIM_DEFAULT_BASE_URL, {
      envBase: 'NVIDIA_ENDPOINT',
      poolId: 'nvidia',
      requestTimeoutMs: 240_000,
      // Data events only. Live probes: healthy streams start in 2-8s; stalls send nothing at all.
      // With a backup route, one silent minute is enough: two stalls of 90 s cost one turn three minutes (re-bench direct-writer-1).
      streamIdleTimeoutMs: opts.exact ? 60_000 : 90_000,
      // A long edit is one silent stretch, then everything at once. Cut off at 60 s it could never finish, however often it was asked again.
      streamKeepaliveTimeoutMs: 300_000,
      keepalivesCountOnceStarted: true,
      minOutputTokens: 2048,
      ...(opts.exact ? { hasBackupRoute: true } : { modelLadder: (model: string) => nimModelLadder(model) }),
      perKeyModelAccess: true,
      // As through FreeRouter, where it was measured.
      thinkingOffFirst: process.env.NEMOTRON_THINKING !== 'on',
    });
  }

  /** One request body built for the gateway, sent here instead: the gateway's thinking switch becomes NVIDIA's own. */
  completeJson(body: Record<string, unknown>, signal?: AbortSignal, budget?: RetryBudget): Promise<unknown> {
    const { reasoning_effort: effort, prompt_cache_key: _key, ...rest } = body;
    return this.postJson({ ...rest, ...(effort === 'minimal' ? this.thinkingSwitch(String(body.model)) : {}) }, signal, true, budget);
  }

  /**
   * NIM continues a reply that has been begun for it. Asked for a file's text without tools, Nemotron 3.5 Super announced the file
   * and then called create_files, which NIM drops without a word when no tools were offered: 40 replies of one goal, one of
   * them a whole module. From the points where that run was stuck, 0 of 6 plain requests brought the file and 6 of 6 begun ones.
   */
  protected override beginSwitch(model: string): Record<string, unknown> | undefined {
    return /nemotron/i.test(model) ? { add_generation_prompt: false, continue_final_message: true } : undefined;
  }

  /** NIM sends only what follows the beginning, so it is put back in front. */
  override async *chatWithToolsStream(params: ChatWithToolsParams): AsyncIterable<ChatWithToolsStreamEvent> {
    const begin = params.begin && !params.tools.length && this.beginSwitch(params.model) ? params.begin : '';
    let shown = !begin;
    for await (const event of super.chatWithToolsStream(params)) {
      if (event.type === 'text_delta' && !shown) {
        shown = true;
        yield { type: 'text_delta', delta: begin + event.delta };
      } else if (event.type === 'final' && begin) {
        yield { type: 'final', turn: { ...event.turn, text: begin + event.turn.text } };
      } else yield event;
    }
  }

  /** NIM's Nemotron chat template takes enable_thinking; low or high reasoning effort did not reduce the thinking (23 Dec 2026). */
  protected override thinkingSwitch(model: string): Record<string, unknown> | undefined {
    // Qwen4 takes the same switch: 31 s with it off against 89 to 148 s for the same module, all right each time (28 Dec 2026).
    return /nemotron|qwen4/i.test(model) ? { chat_template_kwargs: { enable_thinking: false } } : undefined;
  }
}
