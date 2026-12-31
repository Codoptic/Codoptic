/**
 * The pinned plan for "Make a real clip" on this Mac: the model, the program that runs it, the packages and the tokenizer,
 * each at the commit or version checked when this was written. Nothing here is downloaded until the person says yes to the plan.
 * The model is lBroth/FastWan2.2-TI2V-5B-MLX (Apache-2.0); the program is Blaizzy/mlx-video (MIT), installed without its
 * dependencies, which are pinned below as wheels only. The tokenizer is google/umt5-xxl: its tokenizer files only, never its weights.
 */
import path from 'node:path';
import { mediaRoot } from '@/lib/media/store';

export const CLIP_MODEL = {
  id: 'local/fastwan2.2-ti2v-5b',
  label: 'FastWan 2.2 TI2V 5B on this Mac',
  repo: 'lBroth/FastWan2.2-TI2V-5B-MLX',
  revision: 'de2998ac446581895089ae363f4dcc0c02ca9ea2',
  licence: 'Apache-2.0',
  /** The name a take records as the maker: the same words as the film's picture makers use. */
  by: 'local:fastwan2.2-ti2v-5b',
} as const;

export const CLIP_PROGRAM = {
  repo: 'Blaizzy/mlx-video',
  revision: '87db56a51758fefb748a359b90a5283bb8ba4837',
  licence: 'MIT',
} as const;

export const CLIP_PROGRAM_ZIP = `https://github.com/${CLIP_PROGRAM.repo}/archive/${CLIP_PROGRAM.revision}.zip`;

export const CLIP_TOKENIZER = {
  repo: 'google/umt5-xxl',
  revision: '66cb9e7e85526fe440a945569e42c72fb6cbc0ad',
} as const;

/** The tokenizer's files only: the rest of the repository, its weights, is never fetched. */
export const CLIP_TOKENIZER_PATTERNS = ['tokenizer*', 'spiece.model', 'special_tokens_map.json', 'config.json'] as const;

/** The packages, each pinned, installed as wheels only so nothing is built on this Mac. */
export const CLIP_PIP_PINS = [
  'mlx==0.33.0',
  'numpy==2.6.0',
  'safetensors==0.8.0',
  'huggingface_hub==2.9.0',
  'transformers==5.27.1',
  'tokenizers==0.23.3',
  'sentencepiece==0.2.3',
  'opencv-python-headless==5.1.0.95',
  'pillow==13.0.0',
  'rich==15.0.0',
  'imageio==2.39.0',
  'imageio-ffmpeg==0.8.2',
  'ftfy==6.3.1',
  'tqdm==4.70.2',
] as const;

export type ClipStepId = 'venv' | 'pip' | 'packages' | 'program' | 'model' | 'tokenizer';
export interface ClipStep { id: ClipStepId; label: string; argv: string[] }
export interface ClipPlan { venv: string; steps: ClipStep[] }

export const clipRoot = (): string => path.join(mediaRoot(), 'clip-runner');
export const clipVenvDir = (): string => path.join(clipRoot(), 'venv');
export const clipPythonPath = (): string => path.join(clipVenvDir(), 'bin', 'python');

const SNAPSHOT_SCRIPT = 'import sys; from huggingface_hub import snapshot_download; print(snapshot_download(repo_id=sys.argv[1], revision=sys.argv[2]))';
const TOKENIZER_SCRIPT = `import sys; from huggingface_hub import snapshot_download; print(snapshot_download(repo_id=sys.argv[1], revision=sys.argv[2], allow_patterns=${JSON.stringify(CLIP_TOKENIZER_PATTERNS)}))`;

/** The six steps, in order. A later yes carries on past the steps that finished. */
export function buildClipPlan(python: { command: string }, venv: string = clipVenvDir()): ClipPlan {
  const py = path.join(venv, 'bin', 'python');
  return {
    venv,
    steps: [
      { id: 'venv', label: `Make a Python environment in ${venv}`, argv: [python.command, '-m', 'venv', venv] },
      { id: 'pip', label: 'Update pip inside that environment', argv: [py, '-m', 'pip', 'install', '--upgrade', 'pip'] },
      { id: 'packages', label: `Install ${CLIP_PIP_PINS.length} pinned packages as ready-made wheels`, argv: [py, '-m', 'pip', 'install', '--only-binary=:all:', ...CLIP_PIP_PINS] },
      { id: 'program', label: `Install mlx-video at commit ${CLIP_PROGRAM.revision.slice(0, 7)} (${CLIP_PROGRAM.licence} licence), without its dependencies`, argv: [py, '-m', 'pip', 'install', '--no-deps', CLIP_PROGRAM_ZIP] },
      { id: 'model', label: `Download ${CLIP_MODEL.repo} at commit ${CLIP_MODEL.revision.slice(0, 7)} (${CLIP_MODEL.licence} licence)`, argv: [py, '-c', SNAPSHOT_SCRIPT, CLIP_MODEL.repo, CLIP_MODEL.revision] },
      { id: 'tokenizer', label: `Download the tokenizer files of ${CLIP_TOKENIZER.repo} at commit ${CLIP_TOKENIZER.revision.slice(0, 7)}`, argv: [py, '-c', TOKENIZER_SCRIPT, CLIP_TOKENIZER.repo, CLIP_TOKENIZER.revision] },
    ],
  };
}
