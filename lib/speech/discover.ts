import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Backend } from './paths';

export type ModelFormat = 'mlx' | 'ctranslate2' | 'whisper-cpp' | 'openai-whisper' | 'transformers';

export interface FoundModel {
  name: string;
  /** The folder or file on disk. Used as the model when it can be used. */
  path: string;
  format: ModelFormat;
  sizeBytes: number;
  usable: boolean;
  /** What the person reads: "Can be used", or why it cannot. */
  reason: string;
}

export interface ModelScan {
  usable: FoundModel[];
  notUsable: FoundModel[];
}

const FORMAT_NAMES: Record<ModelFormat, string> = {
  mlx: 'MLX',
  ctranslate2: 'faster-whisper',
  'whisper-cpp': 'whisper.cpp',
  'openai-whisper': 'OpenAI Whisper',
  transformers: 'Transformers',
};

/** Which format each runtime reads. A model in any other format is listed, with the reason it cannot be used. */
const RUNS_ON: Record<Backend, ModelFormat> = { mlx: 'mlx', 'faster-whisper': 'ctranslate2' };

async function listDir(dir: string): Promise<string[]> {
  return readdir(dir).catch(() => []);
}

/** The sizes of the named files in a folder, following links to the real files. */
async function sizeOf(dir: string, names: string[]): Promise<number> {
  const sizes = await Promise.all(names.map((name) => stat(path.join(dir, name)).then((s) => (s.isFile() ? s.size : 0), () => 0)));
  return sizes.reduce((total, size) => total + size, 0);
}

const GGML = /^ggml-.*\.bin$/;

/** What kind of model a folder holds, or null. Reads only the names of its files. */
export async function classifyFolder(dir: string): Promise<{ format: ModelFormat; sizeBytes: number } | null> {
  const names = await listDir(dir);
  if (!names.length) return null;
  const hasConfig = names.includes('config.json');
  if (hasConfig && (names.includes('weights.safetensors') || names.includes('weights.npz'))) {
    return { format: 'mlx', sizeBytes: await sizeOf(dir, names) };
  }
  if (hasConfig && names.includes('model.bin')) return { format: 'ctranslate2', sizeBytes: await sizeOf(dir, names) };
  const ggml = names.filter((name) => GGML.test(name));
  if (ggml.length) return { format: 'whisper-cpp', sizeBytes: await sizeOf(dir, ggml) };
  if (hasConfig && (names.includes('pytorch_model.bin') || names.includes('model.safetensors'))) {
    return { format: 'transformers', sizeBytes: await sizeOf(dir, names) };
  }
  return null;
}

function describe(format: ModelFormat, backend: Backend): Pick<FoundModel, 'usable' | 'reason'> {
  if (RUNS_ON[backend] === format) return { usable: true, reason: 'Can be used' };
  if (format === 'mlx' || format === 'ctranslate2') {
    return {
      usable: false,
      reason: backend === 'mlx' ? `A ${FORMAT_NAMES[format]} model. This Mac uses MLX models.` : `A ${FORMAT_NAMES[format]} model. This Mac uses faster-whisper models.`,
    };
  }
  return { usable: false, reason: `Not usable yet: ${FORMAT_NAMES[format]} format.` };
}

/** A Hugging Face cache folder is named models--org--name. */
function hubName(dirName: string): string {
  return dirName.replace(/^models--/, '').replace(/--/g, '/');
}

/** Models in a folder: each folder inside it, and each downloaded revision of a Hugging Face model. */
async function modelsIn(root: string, backend: Backend): Promise<FoundModel[]> {
  const found: FoundModel[] = [];
  const add = async (dir: string, name: string) => {
    const kind = await classifyFolder(dir);
    if (kind) found.push({ name, path: dir, ...kind, ...describe(kind.format, backend) });
  };
  for (const entry of await listDir(root)) {
    const full = path.join(root, entry);
    if (!entry.startsWith('models--')) {
      await add(full, entry);
      continue;
    }
    if (!/whisper/i.test(entry)) continue;
    for (const snapshot of await listDir(path.join(full, 'snapshots'))) {
      await add(path.join(full, 'snapshots', snapshot), hubName(entry));
    }
  }
  return found;
}

/** Whisper files that are not folders, such as an OpenAI .pt file in ~/.cache/whisper. */
async function looseFiles(dir: string, match: (name: string) => boolean, format: ModelFormat, backend: Backend): Promise<FoundModel[]> {
  const found: FoundModel[] = [];
  for (const entry of await listDir(dir)) {
    if (!match(entry)) continue;
    const full = path.join(dir, entry);
    const size = await stat(full).then((s) => s.size, () => 0);
    found.push({ name: entry.replace(/\.(pt|bin)$/, ''), path: full, format, sizeBytes: size, ...describe(format, backend) });
  }
  return found;
}

/** Scan the usual places, plus one folder the person typed. A typed folder may hold models or be one. */
export async function findModels(opts: { home?: string; extraFolder?: string; backend: Backend }): Promise<ModelScan> {
  const home = opts.home ?? os.homedir();
  const found: FoundModel[] = [];
  found.push(...(await modelsIn(path.join(home, '.cache', 'huggingface', 'hub'), opts.backend)));
  found.push(...(await looseFiles(path.join(home, '.cache', 'whisper'), (name) => name.endsWith('.pt'), 'openai-whisper', opts.backend)));
  for (const dir of [path.join(home, 'whisper.cpp', 'models'), path.join(home, '.cache', 'whisper.cpp'), path.join(home, '.cache', 'whisper-cpp')]) {
    found.push(...(await looseFiles(dir, (name) => GGML.test(name), 'whisper-cpp', opts.backend)));
  }
  if (opts.extraFolder && path.isAbsolute(opts.extraFolder)) {
    const own = await classifyFolder(opts.extraFolder).catch(() => null);
    if (own) found.push({ name: path.basename(opts.extraFolder), path: opts.extraFolder, ...own, ...describe(own.format, opts.backend) });
    found.push(...(await modelsIn(opts.extraFolder, opts.backend)));
  }
  const unique = [...new Map(found.map((model) => [model.path, model])).values()];
  const byName = (a: FoundModel, b: FoundModel) => a.name.localeCompare(b.name);
  return {
    usable: unique.filter((model) => model.usable).sort(byName),
    notUsable: unique.filter((model) => !model.usable).sort(byName),
  };
}
