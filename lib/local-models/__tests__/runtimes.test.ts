// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCAL_BASE_URL, RUNTIMES, openAiBaseUrl, runtimeInfo, serverRoot, startCommand } from '../runtimes';

describe('RUNTIMES table', () => {
  it('lists each runtime once, with an OpenAI-style /v1 base URL on localhost', () => {
    const ids = RUNTIMES.map((runtime) => runtime.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const runtime of RUNTIMES) {
      expect(runtime.baseUrl).toMatch(/^http:\/\/localhost:\d+\/v1$/);
    }
  });

  it('keeps the default ports the detector and the docs rely on', () => {
    const port = (id: string) => new URL(runtimeInfo(id as never)!.baseUrl).port;
    expect(port('ollama')).toBe('11434');
    expect(port('lmstudio')).toBe('1234');
    expect(port('llamacpp')).toBe('8080');
    expect(port('vllm')).toBe('8000');
    expect(port('sglang')).toBe('30000');
    expect(port('jan')).toBe('1337');
  });

  it('uses the Ollama address as the default', () => {
    expect(DEFAULT_LOCAL_BASE_URL).toBe(runtimeInfo('ollama')!.baseUrl);
  });
});

describe('runtimeInfo', () => {
  it('finds a runtime by id and returns undefined for an unknown or missing id', () => {
    expect(runtimeInfo('vllm')?.label).toBe('vLLM');
    expect(runtimeInfo(undefined)).toBeUndefined();
    expect(runtimeInfo('nope' as never)).toBeUndefined();
  });
});

describe('startCommand', () => {
  it('fills the model into the start command', () => {
    expect(startCommand('ollama', 'qwen3:4b')).toBe('ollama pull qwen3:4b && ollama serve');
    expect(startCommand('llamacpp', 'unsloth/Qwen3-4B-GGUF')).toBe(
      'llama-server -hf unsloth/Qwen3-4B-GGUF --jinja -c 32768',
    );
  });

  it('keeps the <model> placeholder when no model is given', () => {
    expect(startCommand('vllm', '')).toBe('vllm serve <model> --enable-auto-tool-choice --tool-call-parser hermes');
  });

  it('returns an empty string for an unknown runtime', () => {
    expect(startCommand('nope' as never, 'x')).toBe('');
  });
});

describe('serverRoot', () => {
  it('strips the /v1 path and trailing slashes', () => {
    expect(serverRoot('http://localhost:11434/v1')).toBe('http://localhost:11434');
    expect(serverRoot('http://localhost:11434/v1/')).toBe('http://localhost:11434');
    expect(serverRoot('  http://10.0.0.5:1234/v1//  ')).toBe('http://10.0.0.5:1234');
  });

  it('leaves an address without /v1 as it is', () => {
    expect(serverRoot('http://10.0.0.5:8000')).toBe('http://10.0.0.5:8000');
  });
});

describe('openAiBaseUrl', () => {
  it('falls back to the default when the address is blank', () => {
    expect(openAiBaseUrl('')).toBe(DEFAULT_LOCAL_BASE_URL);
    expect(openAiBaseUrl('   ')).toBe(DEFAULT_LOCAL_BASE_URL);
  });

  it('adds /v1 to a bare origin and trims trailing slashes', () => {
    expect(openAiBaseUrl('http://10.0.0.5:8000')).toBe('http://10.0.0.5:8000/v1');
    expect(openAiBaseUrl('http://10.0.0.5:8000/')).toBe('http://10.0.0.5:8000/v1');
    expect(openAiBaseUrl('http://10.0.0.5:8000/v1/')).toBe('http://10.0.0.5:8000/v1');
  });

  it('keeps a custom path as typed', () => {
    expect(openAiBaseUrl('http://gateway.lan/llm/openai')).toBe('http://gateway.lan/llm/openai');
  });

  it('returns text that is not a URL unchanged, trimmed', () => {
    expect(openAiBaseUrl('  not a url  ')).toBe('not a url');
  });
});
