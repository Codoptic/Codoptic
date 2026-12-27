import { execFile } from 'node:child_process';
import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { redactSecretsDeep, scrubbedChildEnv } from '@/lib/security/secrets';
import { reaToolsDir, reverseDir } from './limits';

/** The REA release this was written against. The skill's CLI fallback pins an older one; check before relying on it. */
export const REA_VERSION = '7.2.0';
export const REA_SIZE_MB = 210;

/**
 * Commands from the reverse-engineer-anything skill that only read a target and print JSON. Dynamic ones
 * (capture, instrument, launch, export, environment build) are not offered.
 */
export const REA_COMMANDS = [
  'analyze-javascript-application',
  'audit-release-exposure',
  'inspect-evidence-bundle',
  'inspect-macho',
  'inspect-native-exports',
  'inspect-binary-hardening',
  'inspect-native-initializers',
  'inspect-pe-resources',
  'trace-application-feature',
  'compare-wasm-interfaces',
] as const;

export type ReaLocation = { found: true; bin: string; via: 'path' | 'codoptic-tools' } | { found: false; message: string };

function isRunnable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Looks for an installed rea on PATH, then in Codoptic's tools folder. Never downloads or installs. */
export function findRea(env: NodeJS.ProcessEnv = process.env): ReaLocation {
  for (const dir of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, 'rea');
    if (isRunnable(candidate)) return { found: true, bin: candidate, via: 'path' };
  }
  const local = path.join(reaToolsDir(), 'node_modules', '.bin', 'rea');
  if (isRunnable(local)) return { found: true, bin: local, via: 'codoptic-tools' };
  return {
    found: false,
    message: `REA is not installed, and Codoptic does not download it. The built-in readers work without it. To use REA, install rea-agents ${REA_VERSION} yourself (about ${REA_SIZE_MB} MB unpacked, MIT): npm install --prefix ${reaToolsDir()} rea-agents@${REA_VERSION}. Or put a rea command on PATH.`,
  };
}

export interface ReaRunResult {
  ok: boolean;
  timedOut: boolean;
  json?: unknown;
  message: string;
}

/** REA's own words for a refusal, which say what to change (another command, another file). */
function reason(json: unknown): string {
  const said = json && typeof json === 'object' ? (json as { message?: unknown }).message : null;
  return typeof said === 'string' ? ` ${said.slice(0, 500)}` : '';
}

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 600_000;

/** The commands offered for a compiled program. A Mac program (Mach-O) is read with inspect-macho; the exports and resources ones read ELF and PE. */
export const REA_NATIVE_COMMANDS = ['inspect-macho', 'inspect-native-exports', 'inspect-pe-resources', 'inspect-binary-hardening', 'inspect-native-initializers', 'audit-release-exposure'] as const;

/**
 * Runs one allowed REA command with positional arguments, no shell and a time limit, and returns its JSON with
 * credentials redacted. Output comes from the target, so it is data.
 */
export function runRea(input: { command: string; args?: string[]; timeoutMs?: number }, env: NodeJS.ProcessEnv = process.env): Promise<ReaRunResult> {
  if (!(REA_COMMANDS as readonly string[]).includes(input.command)) {
    return Promise.resolve({ ok: false, timedOut: false, message: `"${input.command}" is not an allowed REA command. Allowed: ${REA_COMMANDS.join(', ')}.` });
  }
  const args = input.args ?? [];
  if (args.length > 40 || args.some((arg) => typeof arg !== 'string' || arg.length > 2048 || arg.includes('\0') || (arg.startsWith('-') && arg !== '--json'))) {
    return Promise.resolve({ ok: false, timedOut: false, message: 'REA arguments must be at most 40 plain strings (no flags, no NUL bytes).' });
  }
  const located = findRea(env);
  if (!located.found) return Promise.resolve({ ok: false, timedOut: false, message: located.message });
  const timeout = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(input.timeoutMs ?? 120_000)));
  const cwd = reverseDir();
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  // REA needs a recent Node. One kept beside it is used before the Mac's own.
  const childEnv = scrubbedChildEnv(env);
  childEnv.PATH = [path.dirname(located.bin), childEnv.PATH ?? ''].filter(Boolean).join(path.delimiter);
  return new Promise((resolve) => {
    execFile(
      located.bin,
      [input.command, ...args, '--json'],
      { timeout, killSignal: 'SIGKILL', maxBuffer: MAX_OUTPUT_BYTES, env: childEnv, cwd, windowsHide: true },
      (error, stdout) => {
        const timedOut = Boolean(error && (error as NodeJS.ErrnoException & { killed?: boolean }).killed);
        if (timedOut) return resolve({ ok: false, timedOut: true, message: `REA ${input.command} stopped after ${timeout} ms.` });
        if (error && (error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ ok: false, timedOut: false, message: 'REA output was larger than 16 MB; narrow the target.' });
        try {
          const json = redactSecretsDeep(JSON.parse(stdout));
          return resolve({ ok: !error, timedOut: false, json, message: error ? `REA ${input.command} exited with an error.${reason(json)}` : `REA ${input.command} finished.` });
        } catch {
          return resolve({ ok: false, timedOut: false, message: `REA ${input.command} printed no JSON.` });
        }
      },
    );
  });
}
