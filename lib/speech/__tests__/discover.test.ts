import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findModels } from '../discover';

let home: string;
let extra: string;
const put = (dir: string, files: Record<string, number>) => {
  mkdirSync(dir, { recursive: true });
  for (const [name, size] of Object.entries(files)) writeFileSync(path.join(dir, name), Buffer.alloc(size));
};

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'speech-home-'));
  extra = mkdtempSync(path.join(os.tmpdir(), 'speech-extra-'));
  // Hugging Face cache: an MLX model, a CTranslate2 model, and an unrelated model that is not Whisper.
  const hub = path.join(home, '.cache', 'huggingface', 'hub');
  put(path.join(hub, 'models--mlx-community--whisper-large-v3-turbo', 'snapshots', 'abc'), { 'config.json': 10, 'weights.safetensors': 1000 });
  put(path.join(hub, 'models--Systran--faster-whisper-small', 'snapshots', 'def'), { 'config.json': 10, 'model.bin': 500, 'tokenizer.json': 5 });
  put(path.join(hub, 'models--Qwen--Qwen3', 'snapshots', 'ghi'), { 'config.json': 10, 'weights.safetensors': 9999 });
  // whisper.cpp and an OpenAI .pt file.
  put(path.join(home, 'whisper.cpp', 'models'), { 'ggml-base.en.bin': 300 });
  put(path.join(home, '.cache', 'whisper'), { 'large-v3-turbo.pt': 800 });
  // The typed folder holds one model folder.
  put(path.join(extra, 'my-mlx'), { 'config.json': 10, 'weights.npz': 700 });
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(extra, { recursive: true, force: true });
});

describe('findModels', () => {
  it('lists MLX models as usable on an Apple Silicon Mac, and the rest with a reason', async () => {
    const scan = await findModels({ home, extraFolder: extra, backend: 'mlx' });
    expect(scan.usable.map((m) => m.name).sort()).toEqual(['mlx-community/whisper-large-v3-turbo', 'my-mlx']);
    const turbo = scan.usable.find((m) => m.name === 'mlx-community/whisper-large-v3-turbo');
    expect(turbo?.sizeBytes).toBe(1010);
    expect(turbo?.reason).toBe('Can be used');
    const notUsable = scan.notUsable.map((m) => m.name);
    expect(notUsable).toContain('ggml-base.en');
    expect(notUsable).toContain('large-v3-turbo');
    expect(notUsable).toContain('Systran/faster-whisper-small');
    expect(notUsable).not.toContain('Qwen/Qwen3');
  });

  it('marks CTranslate2 models usable for the faster-whisper runtime', async () => {
    const scan = await findModels({ home, backend: 'faster-whisper' });
    expect(scan.usable.map((m) => m.name)).toEqual(['Systran/faster-whisper-small']);
    expect(scan.usable[0]?.format).toBe('ctranslate2');
  });

  it('explains why a whisper.cpp file cannot be used', async () => {
    const scan = await findModels({ home, backend: 'mlx' });
    const cpp = scan.notUsable.find((m) => m.name === 'ggml-base.en');
    expect(cpp?.usable).toBe(false);
    expect(cpp?.reason).toMatch(/whisper\.cpp/);
  });

  it('ignores a typed folder that is not absolute or does not exist', async () => {
    const relative = await findModels({ home, extraFolder: 'models', backend: 'mlx' });
    expect(relative.usable.map((m) => m.name)).not.toContain('my-mlx');
    const missing = await findModels({ home, extraFolder: path.join(extra, 'nope'), backend: 'mlx' });
    expect(missing.usable.map((m) => m.name)).not.toContain('my-mlx');
  });

  it('returns nothing when the Mac has no models at all', async () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), 'speech-empty-'));
    try {
      expect(await findModels({ home: empty, backend: 'mlx' })).toEqual({ usable: [], notUsable: [] });
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
