/**
 * Which models suit this computer, as ranked by llmfit (https://github.com/AlexsJones/llmfit), the approach Prophet
 * takes. Nothing is suggested without it: a hand-kept list goes stale and knows nothing about the machine.
 */
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { RuntimeId } from './runtimes';

/** Publishers of original weights and widely used conversions; hides the long tail of personal fine-tunes llmfit also ranks. */
const KNOWN_PUBLISHERS = new Set([
  'qwen', 'deepseek-ai', 'meta-llama', 'google', 'mistralai', 'microsoft', 'ibm-granite', 'nvidia', 'openai', 'zai-org',
  'moonshotai', 'minimaxai', 'mlx-community', 'lmstudio-community', 'unsloth', 'bartowski', 'ggml-org',
]);
/** llmfit ranks far more than are worth showing, and most are conversions of the same few models. */
const ASKED = 120;
const SHOWN = 8;
const CACHE_MS = 120_000;
const TIMEOUT_MS = 60_000;

export interface FitSuggestion {
  name: string;
  /** What to type as the model name once it is served on the chosen runtime. */
  modelId: string;
  /** The command that downloads or serves it. */
  command: string;
  fit: string;
  parameters?: string;
  memoryGb?: number;
  diskGb?: number;
  speedTps?: number;
  contextLength?: number;
  installed: boolean;
}

export type FitResult =
  | { ok: true; machine: { name: string; memoryGb?: number }; models: FitSuggestion[] }
  | { ok: false; missing: boolean; error: string };

type Row = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const number = (value: unknown): number | undefined => (typeof value === 'number' && value > 0 ? value : undefined);

/** A desktop-launched server often lacks the folders Homebrew and pipx install into. */
function searchPath(): string {
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.cargo', 'bin')];
  return [...(process.env.PATH ?? '').split(path.delimiter), ...extra].filter(Boolean).join(path.delimiter);
}

function run(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // No shell, and only the variables the tool needs: the server's keys stay here.
    execFile(
      'llmfit',
      args,
      { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, env: { NODE_ENV: process.env.NODE_ENV, PATH: searchPath(), HOME: os.homedir(), NO_COLOR: '1' } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

function ggufRepo(row: Row): string {
  const sources = Array.isArray(row.gguf_sources) ? (row.gguf_sources as Row[]) : [];
  const preferred = sources.find((source) => ['unsloth', 'bartowski', 'ggml-org'].includes(text(source.provider))) ?? sources[0];
  return text(preferred?.repo);
}

/** How the chosen runtime names and serves this model, or null when it cannot take the model at all. */
export function serveCommand(row: Row, runtime: RuntimeId): { modelId: string; command: string } | null {
  const name = text(row.name);
  const repo = ggufRepo(row);
  const quant = /^I?Q\d/i.test(text(row.quantization)) ? text(row.quantization) : 'Q4_K_M';
  const mlx = text(row.format) === 'mlx' || /mlx/i.test(name);
  if (!name) return null;
  switch (runtime) {
    case 'llamacpp':
    case 'localai':
      return repo ? { modelId: `${repo}:${quant}`, command: `llama-server -hf ${repo}:${quant} --jinja -c 32768` } : null;
    case 'lmstudio':
    case 'jan': {
      const source = repo || (mlx ? name : '');
      return source ? { modelId: source, command: runtime === 'jan' ? `Download ${source} in Jan` : `lms get ${source}` } : null;
    }
    case 'vllm':
    case 'sglang':
      if (mlx || /gguf/i.test(name)) return null;
      return {
        modelId: name,
        command: runtime === 'vllm'
          ? `vllm serve ${name} --enable-auto-tool-choice --tool-call-parser hermes`
          : `python -m sglang.launch_server --model-path ${name} --port 30000`,
      };
    case 'mlx':
      return mlx ? { modelId: name, command: `mlx_lm.server --model ${name} --port 8080` } : null;
    default: {
      const target = text(row.ollama_name) || (repo ? `hf.co/${repo}:${quant}` : '');
      return target ? { modelId: target, command: `ollama pull ${target}` } : null;
    }
  }
}

export function toSuggestions(rows: Row[], runtime: RuntimeId, limit = SHOWN): FitSuggestion[] {
  const seen = new Set<string>();
  const out: FitSuggestion[] = [];
  const instructed = new Set(rows.map((row) => /^(.*)-(?:instruct|it|chat)\b/i.exec(text(row.name))?.[1]?.toLowerCase()).filter(Boolean));
  for (const row of rows) {
    if (out.length >= limit) break;
    const name = text(row.name);
    const publisher = name.split('/')[0]!.toLowerCase();
    if (!KNOWN_PUBLISHERS.has(publisher)) continue;
    // A base model completes text; it cannot follow the agent. Skip it when its instruct build is ranked too.
    if (instructed.has(name.toLowerCase())) continue;
    const serve = serveCommand(row, runtime);
    if (!serve) continue;
    // One entry per model, not one per quantisation or re-upload.
    const family = name.split('/').pop()!.toLowerCase().replace(/[-_](mlx|gguf|fp8|bnb|awq|gptq)\b.*$|[-_]\d-?bit.*$/g, '');
    if (seen.has(family) || seen.has(serve.modelId)) continue;
    seen.add(family);
    seen.add(serve.modelId);
    out.push({
      name,
      ...serve,
      fit: text(row.fit_level),
      parameters: text(row.parameter_count) || undefined,
      memoryGb: number(row.memory_required_gb),
      diskGb: number(row.disk_size_gb),
      speedTps: number(row.estimated_tps),
      contextLength: number(row.context_length),
      installed: row.installed === true,
    });
  }
  return out;
}

const cache = new Map<string, { data: { system?: Row; models?: Row[] }; at: number }>();

export async function suggestModels(runtime: RuntimeId, exec: (args: string[]) => Promise<string> = run): Promise<FitResult> {
  const args = ['--json', 'recommend', '-n', String(ASKED), '--use-case', 'coding', '--capability', 'tool_use', '--min-fit', 'good', '--no-dashboard'];
  const key = args.join(' ');
  let data = cache.get(key);
  if (!data || Date.now() - data.at > CACHE_MS) {
    try {
      data = { data: JSON.parse(await exec(args)) as { system?: Row; models?: Row[] }, at: Date.now() };
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      return {
        ok: false,
        missing,
        error: missing ? 'llmfit is not installed, so no models can be suggested for this computer.' : 'llmfit did not return a model list.',
      };
    }
    cache.set(key, data);
  }
  const system = data.data.system ?? {};
  return {
    ok: true,
    machine: { name: text(system.cpu_name) || os.cpus()[0]?.model || 'This computer', memoryGb: number(system.total_ram_gb) },
    models: toSuggestions(data.data.models ?? [], runtime),
  };
}

export function resetFitCache(): void {
  cache.clear();
}
