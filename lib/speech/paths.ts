import { accessSync, constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Where Codoptic keeps its own files on this Mac. CODOPTIC_STATE_DIR moves them, which tests use. */
export function stateDir(): string {
  return process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
}

export function whisperDir(): string {
  return path.join(stateDir(), 'whisper');
}

export function venvDir(): string {
  return path.join(whisperDir(), 'venv');
}

export function venvPython(): string {
  return path.join(venvDir(), 'bin', 'python');
}

export type Backend = 'mlx' | 'faster-whisper';

/** MLX on Apple Silicon, faster-whisper (CTranslate2) everywhere else. */
export function backendForThisMac(): Backend {
  return process.platform === 'darwin' && process.arch === 'arm64' ? 'mlx' : 'faster-whisper';
}

/** The small model offered when no model is found: about half a gigabyte, on Hugging Face. */
export const SMALL_MODEL: Record<Backend, { repo: string; approxSize: string }> = {
  mlx: { repo: 'mlx-community/whisper-small-mlx', approxSize: 'about 0.5 GB' },
  'faster-whisper': { repo: 'Systran/faster-whisper-small', approxSize: 'about 0.5 GB' },
};

/**
 * The worker script. It sits in the repository, next to this file. CODOPTIC_WHISPER_WORKER names another copy;
 * a built app started from the project folder finds it under the working directory.
 */
export function workerScript(): string {
  const candidates = [process.env.CODOPTIC_WHISPER_WORKER, path.join(process.cwd(), 'lib', 'speech', 'whisper_worker.py')].filter(
    (value): value is string => Boolean(value),
  );
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.R_OK);
      return candidate;
    } catch {
      /* try the next place */
    }
  }
  return path.join(process.cwd(), 'lib', 'speech', 'whisper_worker.py');
}

/** The ffmpeg binary, from PATH or the usual Homebrew folders. A Mac app started from Finder often lacks Homebrew's folder. */
export function findFfmpeg(): string | null {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, 'ffmpeg');
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* not here */
    }
  }
  return null;
}
