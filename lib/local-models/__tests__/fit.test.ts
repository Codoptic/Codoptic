// @vitest-environment node
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetFitCache, serveCommand, suggestModels, toSuggestions } from '../fit';

/** One llmfit row, with the fields the adapter reads. */
function row(overrides: Record<string, unknown>) {
  return {
    name: 'Qwen/Qwen3-4B',
    fit_level: 'good',
    parameter_count: '4B',
    memory_required_gb: 3.1,
    disk_size_gb: 2.5,
    estimated_tps: 40,
    context_length: 40960,
    installed: false,
    quantization: 'BF16',
    ...overrides,
  };
}

const qwen4b = row({
  gguf_sources: [{ provider: 'unsloth', repo: 'unsloth/Qwen3-4B-GGUF' }],
  ollama_name: 'qwen3:4b',
});

const enoent = () => Object.assign(new Error('spawn llmfit ENOENT'), { code: 'ENOENT' });

beforeEach(() => {
  resetFitCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('serveCommand', () => {
  it('names an Ollama model by its Ollama tag, or pulls a GGUF repo through hf.co', () => {
    expect(serveCommand(qwen4b, 'ollama')).toEqual({ modelId: 'qwen3:4b', command: 'ollama pull qwen3:4b' });
    expect(
      serveCommand(row({ gguf_sources: [{ provider: 'bartowski', repo: 'bartowski/Qwen3-4B-GGUF' }], quantization: 'Q8_0' }), 'ollama'),
    ).toEqual({ modelId: 'hf.co/bartowski/Qwen3-4B-GGUF:Q8_0', command: 'ollama pull hf.co/bartowski/Qwen3-4B-GGUF:Q8_0' });
  });

  it('returns null for Ollama when there is no tag and no GGUF repo', () => {
    expect(serveCommand(row({}), 'ollama')).toBeNull();
  });

  it('prefers a known GGUF publisher over an unknown one for llama.cpp, and defaults the quantisation to Q4_K_M', () => {
    const rowWithTwoSources = row({
      gguf_sources: [
        { provider: 'someone-else', repo: 'someone-else/Qwen3-4B-GGUF' },
        { provider: 'unsloth', repo: 'unsloth/Qwen3-4B-GGUF' },
      ],
    });
    expect(serveCommand(rowWithTwoSources, 'llamacpp')).toEqual({
      modelId: 'unsloth/Qwen3-4B-GGUF:Q4_K_M',
      command: 'llama-server -hf unsloth/Qwen3-4B-GGUF:Q4_K_M --jinja -c 32768',
    });
  });

  it('keeps a Q or IQ quantisation the model reports, and gives LocalAI the same command', () => {
    const iq = row({ gguf_sources: [{ repo: 'unsloth/Qwen3-4B-GGUF' }], quantization: 'IQ4_XS' });
    expect(serveCommand(iq, 'llamacpp')?.modelId).toBe('unsloth/Qwen3-4B-GGUF:IQ4_XS');
    expect(serveCommand(iq, 'localai')?.command).toBe('llama-server -hf unsloth/Qwen3-4B-GGUF:IQ4_XS --jinja -c 32768');
  });

  it('returns null for llama.cpp without a GGUF source', () => {
    expect(serveCommand(row({}), 'llamacpp')).toBeNull();
  });

  it('pulls a repo into LM Studio with lms get, and serves an MLX model by its name', () => {
    expect(serveCommand(qwen4b, 'lmstudio')).toEqual({
      modelId: 'unsloth/Qwen3-4B-GGUF',
      command: 'lms get unsloth/Qwen3-4B-GGUF',
    });
    expect(serveCommand(row({ name: 'mlx-community/Qwen3-4B-4bit', format: 'mlx' }), 'lmstudio')).toEqual({
      modelId: 'mlx-community/Qwen3-4B-4bit',
      command: 'lms get mlx-community/Qwen3-4B-4bit',
    });
  });

  it('asks Jan to download the repo in its own app', () => {
    expect(serveCommand(qwen4b, 'jan')).toEqual({
      modelId: 'unsloth/Qwen3-4B-GGUF',
      command: 'Download unsloth/Qwen3-4B-GGUF in Jan',
    });
  });

  it('serves a Hugging Face model with vLLM and SGLang, and refuses GGUF or MLX for both', () => {
    expect(serveCommand(row({ name: 'Qwen/Qwen3-4B' }), 'vllm')).toEqual({
      modelId: 'Qwen/Qwen3-4B',
      command: 'vllm serve Qwen/Qwen3-4B --enable-auto-tool-choice --tool-call-parser hermes',
    });
    expect(serveCommand(row({ name: 'Qwen/Qwen3-4B' }), 'sglang')).toEqual({
      modelId: 'Qwen/Qwen3-4B',
      command: 'python -m sglang.launch_server --model-path Qwen/Qwen3-4B --port 30000',
    });
    for (const runtime of ['vllm', 'sglang'] as const) {
      expect(serveCommand(row({ name: 'Qwen/Qwen3-4B-GGUF' }), runtime)).toBeNull();
      expect(serveCommand(row({ name: 'mlx-community/Qwen3-4B', format: 'mlx' }), runtime)).toBeNull();
    }
  });

  it('serves only MLX models with mlx_lm.server', () => {
    expect(serveCommand(row({ name: 'mlx-community/Qwen3-4B-4bit', format: 'mlx' }), 'mlx')).toEqual({
      modelId: 'mlx-community/Qwen3-4B-4bit',
      command: 'mlx_lm.server --model mlx-community/Qwen3-4B-4bit --port 8080',
    });
    expect(serveCommand(row({ name: 'Qwen/Qwen3-4B' }), 'mlx')).toBeNull();
  });

  it('returns null for a row with no name', () => {
    expect(serveCommand(row({ name: '' }), 'ollama')).toBeNull();
  });
});

describe('toSuggestions', () => {
  it('keeps only the known publishers', () => {
    const out = toSuggestions(
      [row({ name: 'randomuser/Qwen3-4B-Finetune', ollama_name: 'x:1' }), row({ name: 'Qwen/Qwen3-4B', ollama_name: 'qwen3:4b' })],
      'ollama',
    );
    expect(out.map((s) => s.name)).toEqual(['Qwen/Qwen3-4B']);
  });

  it('skips a base model when its instruct build is ranked too', () => {
    const out = toSuggestions(
      [
        row({ name: 'Qwen/Qwen3-4B', ollama_name: 'qwen3:4b-base' }),
        row({ name: 'Qwen/Qwen3-4B-Instruct-2507', ollama_name: 'qwen3:4b-instruct' }),
        row({ name: 'google/gemma-3-4b', ollama_name: 'gemma3:4b' }),
        row({ name: 'google/gemma-3-4b-it', ollama_name: 'gemma3:4b-it' }),
      ],
      'ollama',
    );
    expect(out.map((s) => s.name)).toEqual(['Qwen/Qwen3-4B-Instruct-2507', 'google/gemma-3-4b-it']);
  });

  it('keeps a base model when no instruct build is ranked', () => {
    const out = toSuggestions([row({ name: 'Qwen/Qwen3-4B', ollama_name: 'qwen3:4b' })], 'ollama');
    expect(out.map((s) => s.name)).toEqual(['Qwen/Qwen3-4B']);
  });

  it('gives one entry per model family, not per quantisation or re-upload', () => {
    const out = toSuggestions(
      [
        row({ name: 'Qwen/Qwen3-8B', ollama_name: 'qwen3:8b' }),
        row({ name: 'bartowski/Qwen3-8B-GGUF', gguf_sources: [{ repo: 'bartowski/Qwen3-8B-GGUF' }] }),
        row({ name: 'Qwen/Qwen3-8B-AWQ', ollama_name: 'qwen3:8b-awq' }),
      ],
      'ollama',
    );
    expect(out.map((s) => s.name)).toEqual(['Qwen/Qwen3-8B']);
  });

  it('drops rows the runtime cannot serve', () => {
    const out = toSuggestions([row({ name: 'Qwen/Qwen3-4B' })], 'ollama');
    expect(out).toEqual([]);
  });

  it('keeps the rank order and stops at the limit', () => {
    const rows = ['A', 'B', 'C', 'D'].map((letter) => row({ name: `Qwen/Model-${letter}`, ollama_name: `m-${letter}` }));
    expect(toSuggestions(rows, 'ollama', 2).map((s) => s.name)).toEqual(['Qwen/Model-A', 'Qwen/Model-B']);
  });

  it('maps the fit fields and marks what is installed', () => {
    const [suggestion] = toSuggestions([row({ ...qwen4b, installed: true })], 'ollama');
    expect(suggestion).toEqual({
      name: 'Qwen/Qwen3-4B',
      modelId: 'qwen3:4b',
      command: 'ollama pull qwen3:4b',
      fit: 'good',
      parameters: '4B',
      memoryGb: 3.1,
      diskGb: 2.5,
      speedTps: 40,
      contextLength: 40960,
      installed: true,
    });
  });

  it('leaves the numbers out when llmfit gives zero or nothing', () => {
    const [suggestion] = toSuggestions([row({ ...qwen4b, memory_required_gb: 0, estimated_tps: undefined, parameter_count: '' })], 'ollama');
    expect(suggestion).toMatchObject({ memoryGb: undefined, speedTps: undefined, parameters: undefined, installed: false });
  });

  it('BUG fit.ts:131: limit 0 still returns one suggestion, because the limit is checked after the push', () => {
    const out = toSuggestions([qwen4b], 'ollama', 0);
    expect(out).toHaveLength(0);
  });
});

describe('suggestModels', () => {
  it('reports llmfit as missing when the binary does not exist (exec rejects with ENOENT)', async () => {
    const exec = vi.fn(async () => {
      throw enoent();
    });
    const result = await suggestModels('ollama', exec);
    expect(result).toEqual({
      ok: false,
      missing: true,
      error: 'llmfit is not installed, so no models can be suggested for this computer.',
    });
  });

  it('reports a bad JSON answer as a failure that is not a missing tool', async () => {
    const exec = vi.fn(async () => 'this is not json');
    const result = await suggestModels('ollama', exec);
    expect(result).toEqual({ ok: false, missing: false, error: 'llmfit did not return a model list.' });
  });

  it('reports other exec failures as not missing', async () => {
    const exec = vi.fn(async () => {
      throw Object.assign(new Error('killed'), { code: 143 });
    });
    expect(await suggestModels('ollama', exec)).toMatchObject({ ok: false, missing: false });
  });

  it('asks llmfit for coding models that can call tools, and returns the machine and suggestions', async () => {
    const exec = vi.fn(async (_args: string[]) =>
      JSON.stringify({
        system: { cpu_name: 'Apple M5 Pro', total_ram_gb: 48 },
        models: [qwen4b, row({ name: 'randomuser/x', ollama_name: 'x' })],
      }),
    );
    const result = await suggestModels('ollama', exec);

    expect(exec).toHaveBeenCalledTimes(1);
    const args = exec.mock.calls[0]![0];
    expect(args).toEqual(
      expect.arrayContaining(['--json', 'recommend', '-n', '120', '--use-case', 'coding', '--capability', 'tool_use', '--min-fit', 'good']),
    );
    expect(result).toEqual({
      ok: true,
      machine: { name: 'Apple M5 Pro', memoryGb: 48 },
      models: [expect.objectContaining({ name: 'Qwen/Qwen3-4B', modelId: 'qwen3:4b' })],
    });
  });

  it('falls back to the OS CPU name and no memory figure when llmfit gives no system block', async () => {
    const exec = vi.fn(async () => JSON.stringify({ models: [] }));
    const result = await suggestModels('ollama', exec);
    expect(result).toEqual({
      ok: true,
      machine: { name: os.cpus()[0]?.model || 'This computer', memoryGb: undefined },
      models: [],
    });
  });

  it('answers a repeat request from the cache, and asks again after resetFitCache', async () => {
    const exec = vi.fn(async () => JSON.stringify({ system: {}, models: [qwen4b] }));
    await suggestModels('ollama', exec);
    await suggestModels('lmstudio', exec);
    expect(exec).toHaveBeenCalledTimes(1);

    resetFitCache();
    await suggestModels('ollama', exec);
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failure, so the next request asks llmfit again', async () => {
    const exec = vi
      .fn<(args: string[]) => Promise<string>>()
      .mockRejectedValueOnce(enoent())
      .mockResolvedValueOnce(JSON.stringify({ system: {}, models: [qwen4b] }));

    expect((await suggestModels('ollama', exec)).ok).toBe(false);
    expect(await suggestModels('ollama', exec)).toMatchObject({ ok: true });
    expect(exec).toHaveBeenCalledTimes(2);
  });
});
