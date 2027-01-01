/**
 * Runs the clip program once for one clip: one child per clip, which reads its progress lines and ends at once when the person
 * presses Stop. The program is shipped as a source string (clipRunnerSource.ts) and written into the media folder first, so a
 * built copy started from any folder can run it. The child gets only the allow-listed environment (lib/media/childEnv.ts).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { childEnv } from '@/lib/media/childEnv';
import { CLIP_RUNNER_SOURCE } from './clipRunnerSource';

export const CLIP_RUNNER_FILE = 'clipRunner.py';
/** How long a child has to end after the polite stop before it is ended by force. */
const STOP_WAIT_MS = 5_000;
const MISSING = 'The clip program is missing. Set it up again.';
const GENERIC = 'The clip could not be made. Try again.';

export interface ClipRun {
  modelDir: string;
  tokenizerDir: string;
  picture: string;
  prompt: string;
  out: string;
  width: number;
  height: number;
  frames: number;
  seed: number;
}

export interface ClipChild {
  kill(signal: NodeJS.Signals): boolean;
  /** Resolves once the child has ended: its exit code, or couldNotStart when it never began. */
  exited: Promise<{ code: number | null; couldNotStart: boolean }>;
}

/** Starts the program with its arguments; each line it prints on stdout is passed to onLine as it comes. */
export type ClipSpawn = (command: string, args: string[], onLine: (line: string) => void) => ClipChild;

export interface ClipChildDeps {
  python: string;
  script: string;
  spawn: ClipSpawn;
  stopWaitMs?: number;
}

export interface ClipRunContext {
  signal: AbortSignal;
  says(line: string, progress: number | null): void;
}

export type ClipOutcome = { ok: true; out: string; framesKept: number } | { ok: false; says: string; stopped?: true };

/** Writes the shipped program into the folder (only when it differs) and returns its path. */
export function materialiseClipRunner(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, CLIP_RUNNER_FILE);
  const current = existsSync(target) ? readFileSync(target, 'utf8') : null;
  if (current !== CLIP_RUNNER_SOURCE) writeFileSync(target, CLIP_RUNNER_SOURCE, { mode: 0o644 });
  return target;
}

/** The arguments the program takes, in the order its parser reads them. */
export function clipArgs(run: ClipRun): string[] {
  return ['--model-dir', run.modelDir, '--tokenizer-dir', run.tokenizerDir, '--picture', run.picture, '--prompt', run.prompt, '--out', run.out, '--width', String(run.width), '--height', String(run.height), '--frames', String(run.frames), '--seed', String(run.seed)];
}

export type ClipLine =
  | { kind: 'progress'; fraction: number; words: string }
  | { kind: 'done'; file: string; framesKept: number }
  | { kind: 'failed'; words: string };

/** One line the program printed, or null for any line that is not one of its three. */
export function parseClipLine(line: string): ClipLine | null {
  const progress = /^PROGRESS (\d(?:\.\d+)?) (.+)$/.exec(line);
  if (progress) return { kind: 'progress', fraction: Number(progress[1]), words: progress[2]! };
  const done = /^DONE (.+) (\d+)$/.exec(line);
  if (done) return { kind: 'done', file: done[1]!, framesKept: Number(done[2]) };
  const failed = /^FAILED (.+)$/.exec(line);
  if (failed) return { kind: 'failed', words: failed[1]! };
  return null;
}

/** Runs one clip to its end. Stop ends the child at once; a finished file is always reported as done. */
export async function runClipChild(run: ClipRun, deps: ClipChildDeps, ctx: ClipRunContext): Promise<ClipOutcome> {
  if (ctx.signal.aborted) return { ok: false, says: 'Stopped.', stopped: true };
  let done: { file: string; framesKept: number } | null = null;
  let failed: string | null = null;
  const onLine = (line: string) => {
    const parsed = parseClipLine(line);
    if (!parsed) return;
    if (parsed.kind === 'progress') ctx.says(parsed.words, parsed.fraction);
    else if (parsed.kind === 'done') done = { file: parsed.file, framesKept: parsed.framesKept };
    else failed = parsed.words;
  };
  const child = deps.spawn(deps.python, [deps.script, ...clipArgs(run)], onLine);
  const waitMs = deps.stopWaitMs ?? STOP_WAIT_MS;
  let forced: ReturnType<typeof setTimeout> | null = null;
  let giveUp: ReturnType<typeof setTimeout> | null = null;
  // After a Stop the child gets the polite signal, then the forced one. If it still has not ended (for example it is stuck in
  // disk wait), the run stops waiting for it too, so the heavy lock is freed and the next job is not held up for good.
  let resolveGaveUp!: (value: null) => void;
  const gaveUp = new Promise<null>((resolve) => (resolveGaveUp = resolve));
  const onAbort = () => {
    child.kill('SIGTERM');
    forced = setTimeout(() => child.kill('SIGKILL'), waitMs);
    forced.unref();
    giveUp = setTimeout(() => resolveGaveUp(null), waitMs * 2);
    giveUp.unref();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });
  const end = await Promise.race<{ code: number | null; couldNotStart: boolean } | null>([child.exited, gaveUp]);
  ctx.signal.removeEventListener('abort', onAbort);
  if (forced) clearTimeout(forced);
  if (giveUp) clearTimeout(giveUp);
  const finished = done as { file: string; framesKept: number } | null;
  // The file is the one this run asked for, never a path the program printed.
  if (finished) return { ok: true, out: run.out, framesKept: finished.framesKept };
  if (ctx.signal.aborted) return { ok: false, says: end === null ? 'Stopped. The clip program did not end, so it was left behind.' : 'Stopped.', stopped: true };
  if (end === null) return { ok: false, says: GENERIC };
  if (end.couldNotStart) return { ok: false, says: MISSING };
  return { ok: false, says: (failed as string | null) ?? GENERIC };
}

/** The real child: stdin stays open as the program's lifeline, and stdout is read line by line. */
export const spawnClipChild: ClipSpawn = (command, args, onLine) => {
  const child = spawn(command, args, { env: childEnv({ HF_HUB_OFFLINE: '1' }), stdio: ['pipe', 'pipe', 'pipe'] });
  createInterface({ input: child.stdout }).on('line', onLine);
  child.stderr.resume();
  const exited = new Promise<{ code: number | null; couldNotStart: boolean }>((resolve) => {
    child.on('error', () => resolve({ code: null, couldNotStart: true }));
    child.on('close', (code) => resolve({ code, couldNotStart: false }));
  });
  return { kill: (signal) => child.kill(signal), exited };
};
