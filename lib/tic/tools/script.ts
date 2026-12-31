/**
 * run_script: a short Python or JavaScript script Tic writes, run inside its own folder under the Mac sandbox (no network, no
 * other apps, nothing outside the folder but what the interpreter needs). Free: it changes only Tic's own folder. Its output is
 * private or outside words when the conversation or the folder it reads holds them.
 */
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ToolSpec } from '@/lib/agent/providers/types';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { seatbeltWorks } from '@/lib/code-space/runtime/sandboxRuntime';
import { markMadeFile } from '../store';
import { object, type TicTool, type ToolAction, type ToolContext, type ToolOutcome } from '../tool';
import { packagesFolder } from '../packages/install';
import { ensureTicFolder, folderFlags, ticFilesFolder } from './work';
import { DEFAULT_SECONDS, interpreterFor, MAX_SECONDS, MEMORY_BYTES, runSandboxed, type Interpreter, type RunInput, type RunResult } from '../script/run';

export interface ScriptDeps {
  folder?: string;
  /** Where installed packages are (packages/install.ts). */
  packages?: string;
  /** Whether the Mac sandbox can run here. Left out, it is probed; when false no script tool is offered. */
  available?: boolean;
  /** The runner, passed in so tests can fake it. */
  run?: (input: RunInput) => Promise<RunResult>;
  /** The interpreter for a language, passed in so tests can fake it. Left out, the one installed on this computer is used. */
  interpreter?: (language: 'python' | 'javascript') => Interpreter | undefined;
}

const CODE_MAX_CHARS = 200_000;
const TAIL_LINES = 30;
const TAIL_CHARS = 4_000;

const failed = (message: string): ToolOutcome => ({ text: message, failed: true });

/** "python", "py", "python3" are Python; "js", "node", "javascript" are JavaScript. Anything else is refused. */
export function languageOf(value: unknown): 'python' | 'javascript' | undefined {
  const word = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (/^(py|python|python3)$/u.test(word)) return 'python';
  if (/^(js|node|nodejs|javascript)$/u.test(word)) return 'javascript';
  return undefined;
}

/** The last lines of a stream, shortened to a few thousand characters, so the reply stays small. */
export function lastLines(output: string): string {
  const lines = output.replace(/\s+$/u, '').split('\n');
  const tail = lines.slice(-TAIL_LINES).join('\n');
  return tail.length > TAIL_CHARS ? tail.slice(-TAIL_CHARS) : tail;
}

/** Every file under the folder with its size and time, bounded, so what a run changed can be told. */
async function snapshot(folder: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8 || found.size > 5_000) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.isFile()) {
        const info = await stat(full).catch(() => null);
        if (info) found.set(full, `${info.size}:${info.mtimeMs}`);
      }
    }
  };
  await walk(folder, 0);
  return found;
}

/** Names the script made or changed: new files, or files whose size or time moved. The script's own file is left out. */
export function changedBetween(before: Map<string, string>, after: Map<string, string>, own: string): string[] {
  return [...after].filter(([file, mark]) => file !== own && before.get(file) !== mark && !file.includes(`${path.sep}.versions${path.sep}`)).map(([file]) => file);
}

/**
 * The interpreter a script uses: Tic's own Python environment when packages were installed for it, and the npm folder for
 * JavaScript. Without them, the Mac's own interpreter is used, with nothing added.
 */
export function withPackages(packages: string, language: 'python' | 'javascript', base: Interpreter | undefined, exists: (file: string) => boolean = existsSync): Interpreter | undefined {
  if (!base) return base;
  if (language === 'python') {
    const venvPython = path.join(packages, 'python', 'venv', 'bin', 'python');
    return exists(venvPython) ? { ...base, command: venvPython } : base;
  }
  const modules = path.join(packages, 'npm', 'node_modules');
  return exists(modules) ? { ...base, env: { NODE_PATH: modules } } : base;
}

/** A file name a script may carry: letters, digits and dashes. */
const slug = (value: unknown): string => (typeof value === 'string' ? value : '').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40);

export function scriptTools(deps: ScriptDeps = {}): TicTool[] {
  // Without the Mac sandbox a script could reach the person's files, so the tool is not offered at all.
  const available = deps.available ?? seatbeltWorks();
  if (!available) return [];
  const folder = ticFilesFolder(deps.folder);
  const packages = deps.packages ?? packagesFolder();
  const run = deps.run ?? runSandboxed;
  const findInterpreter = deps.interpreter ?? ((language: 'python' | 'javascript') => interpreterFor(language, existsSync));
  const spec: ToolSpec = {
    name: 'run_script',
    description: `Run a short Python or JavaScript script you write, inside Tic's folder. No internet and no other apps; it can read and write only Tic's folder. Stops after ${DEFAULT_SECONDS} seconds unless you ask for up to ${MAX_SECONDS}. Its files stay in Tic's folder.`,
    inputSchema: object({
      language: { type: 'string', description: 'python or javascript.' },
      code: { type: 'string', description: 'The whole script.' },
      name: { type: 'string', description: 'Optional. A short name for the file, such as totals.' },
      seconds: { type: 'number', description: `Optional. How long it may run, up to ${MAX_SECONDS}. Default ${DEFAULT_SECONDS}.` },
    }, ['language', 'code']),
  };
  return [{
    spec,
    describe: (): ToolAction => ({ kind: 'change', preview: 'Run a script in your Tic folder, with no internet.' }),
    async run(input, context: ToolContext): Promise<ToolOutcome> {
      const language = languageOf(input.language);
      if (!language) return failed('Say python or javascript for the language.');
      const code = typeof input.code === 'string' ? input.code : '';
      if (!code.trim()) return failed('Give the script in code.');
      if (code.length > CODE_MAX_CHARS) return failed(`The script is longer than ${CODE_MAX_CHARS} characters. Split it into smaller scripts.`);
      const requested = Number(input.seconds);
      const seconds = Number.isFinite(requested) && requested > 0 ? Math.min(MAX_SECONDS, Math.max(1, Math.round(requested))) : DEFAULT_SECONDS;
      const interpreter = withPackages(packages, language, findInterpreter(language));
      if (!interpreter) return failed(language === 'python' ? 'This Mac has no Python 3 for scripts.' : 'Tic has no JavaScript runner here.');
      try {
        const folderMarks = await folderFlags(context.ticId, folder);
        const isPrivate = context.private === true || folderMarks.private;
        const outside = context.untrusted === true || folderMarks.untrusted;
        const dir = path.join(folder, 'scripts');
        await ensureTicFolder(context.ticId, folder, dir, isPrivate, outside);
        const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
        const named = slug(input.name) || 'script';
        const file = path.join(dir, `${stamp}-${named}.${language === 'python' ? 'py' : 'js'}`);
        const rel = path.relative(folder, file);
        await writeFileAtomic(file, code, 0o600);
        if (context.ticId) await markMadeFile(context.ticId, file, { private: isPrivate, outside, goal: context.goal });
        const before = await snapshot(folder);
        const result = await run({ interpreter, folder, file, packages, seconds, memoryBytes: MEMORY_BYTES, signal: context.signal });
        const after = await snapshot(folder);
        const made = changedBetween(before, after, file);
        if (context.ticId) for (const item of made) await markMadeFile(context.ticId, item, { private: isPrivate, outside, goal: context.goal });
        const names = made.map((item) => path.relative(folder, item));
        const lines = [`Ran ${rel}. Exit code ${result.code ?? 'none'}.`];
        if (result.timedOut) lines.push(`It was stopped after ${seconds} seconds.`);
        if (result.stopped) lines.push('It was stopped.');
        if (result.overMemory) lines.push('It was stopped for using more than 1 GB of memory.');
        const tail = lastLines(result.stdout);
        if (tail) lines.push(`Last lines of output:\n${tail}`);
        const errors = lastLines(result.stderr);
        if (errors) lines.push(`Errors:\n${errors}`);
        if (result.outputCut) lines.push('The output was cut short.');
        lines.push(names.length ? `Files it made: ${names.join(', ')}.` : 'It made no files.');
        const stopped = result.timedOut || result.stopped || result.overMemory || result.code !== 0;
        return { text: lines.join('\n'), failed: stopped || undefined, private: isPrivate || undefined, untrusted: outside || undefined };
      } catch (error) {
        return failed(error instanceof Error ? error.message : 'The script could not run.');
      }
    },
  }];
}

