/**
 * The local model servers Codoptic knows, as data the browser and the server share: where each listens by default,
 * how to start it so the agent can call tools, and which command serves a model on it.
 */

export type RuntimeId = 'ollama' | 'lmstudio' | 'llamacpp' | 'vllm' | 'sglang' | 'mlx' | 'jan' | 'localai' | 'openai-compatible';

export interface RuntimeInfo {
  id: RuntimeId;
  label: string;
  /** The OpenAI-compatible base URL on this computer with the server's default port. */
  baseUrl: string;
  /** How to start it with tool calling on. `<model>` is replaced by the chosen model. */
  start: string;
  /** What a person has to know for the agent to work on it. */
  note: string;
}

export const RUNTIMES: readonly RuntimeInfo[] = [
  {
    id: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    start: 'ollama pull <model> && ollama serve',
    note: 'Codoptic sets the context window on each request, so the server default does not cut long prompts short.',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    start: 'lms get <model> && lms server start',
    note: 'Set the context length when you load the model in LM Studio; a small one cuts long prompts short.',
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp',
    baseUrl: 'http://localhost:8080/v1',
    start: 'llama-server -hf <model> --jinja -c 32768',
    note: '--jinja is needed for tool calls, and -c sets the context window.',
  },
  {
    id: 'vllm',
    label: 'vLLM',
    baseUrl: 'http://localhost:8000/v1',
    start: 'vllm serve <model> --enable-auto-tool-choice --tool-call-parser hermes',
    note: 'The tool-call parser must match the model: hermes (Qwen), llama3_json (Llama 3), mistral, gpt-oss with openai.',
  },
  {
    id: 'sglang',
    label: 'SGLang',
    baseUrl: 'http://localhost:30000/v1',
    start: 'python -m sglang.launch_server --model-path <model> --tool-call-parser qwen --port 30000',
    note: 'The tool-call parser must match the model.',
  },
  {
    id: 'mlx',
    label: 'MLX',
    baseUrl: 'http://localhost:8080/v1',
    start: 'mlx_lm.server --model <model> --port 8080',
    note: 'Apple silicon only. It shares port 8080 with llama.cpp.',
  },
  {
    id: 'jan',
    label: 'Jan',
    baseUrl: 'http://localhost:1337/v1',
    start: 'Turn on the local API server in Jan and load <model>',
    note: 'Jan asks for the API key set in its local server settings.',
  },
  {
    id: 'localai',
    label: 'LocalAI',
    baseUrl: 'http://localhost:8080/v1',
    start: 'local-ai run <model>',
    note: 'Tool calls depend on the backend the model uses.',
  },
];

export const DEFAULT_LOCAL_BASE_URL = 'http://localhost:11434/v1';

export function runtimeInfo(id: RuntimeId | undefined): RuntimeInfo | undefined {
  return RUNTIMES.find((runtime) => runtime.id === id);
}

export function startCommand(id: RuntimeId, model: string): string {
  return (runtimeInfo(id)?.start ?? '').replaceAll('<model>', model || '<model>');
}

/** One model a local server offers, with what the server says about it. */
export interface LocalModel {
  id: string;
  /** Tokens the server will take for one request, when it says so. */
  contextWindow?: number;
  /** The longest context the model was trained for, when the server says so. */
  maxContext?: number;
  /** False only when the server says the model cannot call tools. */
  tools?: boolean;
  vision?: boolean;
  thinking?: boolean;
  sizeBytes?: number;
  loaded?: boolean;
}

export interface DetectedRuntime {
  runtime: RuntimeId;
  label: string;
  baseUrl: string;
  version?: string;
  models: LocalModel[];
}

/** `http://host:port` without the OpenAI path, where the runtimes keep their own routes. */
export function serverRoot(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

/** The base URL as the OpenAI-compatible routes expect it: an address typed without `/v1` gets it. */
export function openAiBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_LOCAL_BASE_URL;
  try {
    const url = new URL(trimmed);
    return url.pathname === '/' ? `${trimmed}/v1` : trimmed;
  } catch {
    return trimmed;
  }
}
