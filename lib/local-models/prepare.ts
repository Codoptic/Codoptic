/**
 * Find out how much a local model can take, and tell the rest of the app, before the first request is sized for it.
 * A local server's window is nothing like a hosted model's: guessed at 128k, Ollama silently cut long prompts to fit
 * (9,000 words arrived as 2,050 tokens at a 4k window, live, Ollama 0.40).
 */
import os from 'node:os';
import { setContextWindow } from '@/lib/code-space/runtime/contextWindowManager';
import { setModelImageInput } from '@/lib/agent/providers/vision';
import { describeOllamaModel, inspectServer, isOllama, type ProbeOptions } from './probe';
import { openAiBaseUrl, type LocalModel } from './runtimes';

/**
 * The context Codoptic asks Ollama for when the person set none. Ollama's own default follows graphics memory and is
 * 4k on small machines, which cannot hold the agent's instructions and one file.
 */
export function autoContextWindow(maxContext: number | undefined, totalMemoryBytes = os.totalmem()): number {
  const gib = totalMemoryBytes / 1024 ** 3;
  const wanted = gib >= 32 ? 65_536 : gib >= 16 ? 32_768 : 16_384;
  return Math.min(wanted, maxContext ?? wanted);
}

export interface LocalModelFacts {
  ollama: boolean;
  /** Tokens per request: what is asked of Ollama, or what another server says it has. Undefined when nobody says. */
  contextWindow?: number;
  model?: LocalModel;
}

const cache = new Map<string, { facts: LocalModelFacts; at: number }>();
const CACHE_MS = 30_000;

export async function prepareLocalModel(
  input: { baseUrl?: string; model: string; contextWindow?: number } & ProbeOptions,
): Promise<LocalModelFacts> {
  const baseUrl = openAiBaseUrl(input.baseUrl ?? '');
  const key = `${baseUrl} ${input.model} ${input.contextWindow ?? ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return register(input.model, hit.facts);

  const ollama = await isOllama(baseUrl, input);
  let model: LocalModel | undefined;
  if (ollama) {
    model = (await describeOllamaModel(baseUrl, input.model, input).catch(() => null)) ?? undefined;
  } else {
    const server = await inspectServer(baseUrl, input).catch(() => null);
    model = server?.models.find((m) => m.id === input.model) ?? (server?.models.length === 1 ? server.models[0] : undefined);
  }
  const contextWindow = ollama
    ? input.contextWindow ?? autoContextWindow(model?.maxContext)
    : model?.contextWindow ?? input.contextWindow;
  const facts: LocalModelFacts = { ollama, ...(contextWindow ? { contextWindow } : {}), ...(model ? { model } : {}) };
  // A server that described nothing may still be starting, so only an answer is remembered.
  if (ollama || model) cache.set(key, { facts, at: Date.now() });
  return register(input.model, facts);
}

function register(model: string, facts: LocalModelFacts): LocalModelFacts {
  if (facts.contextWindow) setContextWindow(model, facts.contextWindow);
  if (typeof facts.model?.vision === 'boolean') setModelImageInput(model, facts.model.vision);
  return facts;
}

export function resetPreparedModels(): void {
  cache.clear();
}
