/**
 * Connects the run commands to a real terminal: the server address and token, one line editor for questions and typed
 * lines, Ctrl-C, and the output that keeps a typed line at the bottom. scripts/codoptic.ts calls this; it holds no
 * command logic of its own.
 */
import readline from 'node:readline';
import { EXIT, isLocalServerUrl } from './exec';
import { COMPLETION_SHELLS, completionScript, type CompletionShell } from './completion';
import { RUN_COMMANDS, RUN_HELP, runRunCommand, type RunCommandDeps, type RunCommandName } from './runCommands';
import { RunClient, RunCommandError } from './runClient';
import { colourOn, makeStyle } from './terminalSafe';
import type { FollowIO } from './follow';
import { runExport } from '../../cli/exportCommand';
import { runUsage } from '../../cli/usageCommand';

export const TERMINAL_COMMANDS = [...RUN_COMMANDS, 'completion', 'usage', 'export'] as const;

export interface TerminalEnv {
  argv: string[];
  env: Record<string, string | undefined>;
  cwd: string;
  stdin: NodeJS.ReadStream & { isTTY?: boolean };
  stdout: NodeJS.WriteStream & { isTTY?: boolean };
  stderr: NodeJS.WriteStream;
  fetch: typeof fetch;
  headers: () => Record<string, string>;
  readStdin: () => Promise<string>;
  /** Continues a finished conversation on the server at baseUrl. Supplied by the entry point, which holds the provider credentials. */
  continueConversation: (request: { sessionId: string; projectRoot: string; mode: string; prompt: string }, baseUrl: string) => Promise<number>;
}

/** Takes --base-url, --allow-remote and --cwd out of the arguments, so the command sees only its own. */
export function takeConnectionOptions(argv: string[], env: Record<string, string | undefined>, cwd: string): { rest: string[]; baseUrl: string; allowRemote: boolean; folder: string; error?: string } {
  const rest: string[] = [];
  let baseUrl = env.CODOPTIC_URL?.trim() || 'http://127.0.0.1:3000';
  let allowRemote = false;
  let folder = cwd;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--allow-remote') allowRemote = true;
    else if (arg === '--base-url' || arg === '--cwd') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) return { rest, baseUrl, allowRemote, folder, error: `${arg} needs a value.` };
      if (arg === '--cwd') folder = value;
      else if (/^https?:\/\//i.test(value)) baseUrl = value.replace(/\/+$/, '');
      else return { rest, baseUrl, allowRemote, folder, error: '--base-url must start with http:// or https://' };
      i += 1;
    } else rest.push(arg);
  }
  return { rest, baseUrl, allowRemote, folder };
}

/** Runs one of the terminal commands and returns its exit code. Errors a person can act on are printed, not thrown. */
export async function runTerminalCommand(command: string, env: TerminalEnv): Promise<number> {
  if (command === 'completion') {
    const shell = env.argv.find((arg) => arg !== 'completion');
    if (!shell || !(COMPLETION_SHELLS as readonly string[]).includes(shell)) {
      env.stderr.write(`codoptic completion needs a shell: ${COMPLETION_SHELLS.join(', ')}. Example: codoptic completion zsh\n`);
      return EXIT.usage;
    }
    env.stdout.write(completionScript(shell as CompletionShell));
    return EXIT.ok;
  }
  const connection = takeConnectionOptions(env.argv, env.env, env.cwd);
  if (connection.error) {
    env.stderr.write(`codoptic: ${connection.error}\n`);
    return EXIT.usage;
  }
  if (!connection.allowRemote && !isLocalServerUrl(connection.baseUrl)) {
    env.stderr.write(`codoptic: ${connection.baseUrl} is not this machine. The API token is sent to the server, so pass --allow-remote if that is what you mean.\n`);
    return EXIT.usage;
  }
  if (command === 'usage' || command === 'export') {
    const client = new RunClient({ baseUrl: connection.baseUrl, fetch: env.fetch, headers: env.headers });
    const print = (text: string) => void env.stdout.write(text);
    try {
      if (command === 'usage') return await runUsage(connection.rest, { client, stdout: print });
      return await runExport(connection.rest, { client, cwd: connection.folder, env: env.env, now: () => new Date(), stdout: print });
    } catch (error) {
      if (error instanceof RunCommandError) {
        env.stderr.write(`codoptic: ${error.message}\n`);
        return error.exitCode;
      }
      throw error;
    }
  }
  const name = command as RunCommandName;
  if (connection.rest.includes('--help') || connection.rest.includes('-h')) {
    env.stdout.write(`${RUN_HELP[name]}\n`);
    return EXIT.ok;
  }
  const interactive = Boolean(env.stdin.isTTY && env.stdout.isTTY);
  // Ctrl-C stops following (the run keeps going) or, for the other commands, cancels the question being asked. Nothing is sent then.
  const controller = new AbortController();
  let interruptHook: (() => void) | undefined;
  const interrupted = new Promise<number>((resolve) => {
    const onInterrupt = () => {
      controller.abort();
      if (name === 'follow') return;
      env.stderr.write('\nCancelled. Nothing was changed.\n');
      resolve(EXIT.cancelled);
    };
    process.once('SIGINT', onInterrupt);
    interruptHook = onInterrupt;
  });
  const style = makeStyle(colourOn(Boolean(env.stdout.isTTY), env.env));
  const client = new RunClient({ baseUrl: connection.baseUrl, fetch: env.fetch, headers: env.headers });
  let rl: readline.Interface | undefined;
  const lineQueue: string[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  const terminal = () => {
    if (rl || !interactive) return rl;
    rl = readline.createInterface({ input: env.stdin, output: env.stdout, terminal: true, prompt: '› ' });
    rl.on('line', (line) => {
      lineQueue.push(line);
      wake?.();
    });
    rl.on('close', () => {
      closed = true;
      wake?.();
    });
    // Ctrl-C at the prompt is the same as Ctrl-C anywhere: the command decides what that means.
    rl.on('SIGINT', () => interruptHook?.());
    return rl;
  };
  // Writes that keep a half-typed line at the bottom. A complete line clears and redraws the prompt; a partial one is written as it is.
  const emit = (stream: NodeJS.WriteStream, text: string) => {
    const editor = interactive ? terminal() : undefined;
    if (!editor || !text.endsWith('\n')) return void stream.write(text);
    readline.cursorTo(stream, 0);
    readline.clearLine(stream, 0);
    stream.write(text);
    editor.prompt(true);
  };
  const ask = (question: string): Promise<string | null> => {
    if (!interactive) return Promise.resolve(null);
    return new Promise((resolve) => terminal()!.question(question, (answer) => resolve(answer)));
  };
  const lines = interactive
    ? (async function* () {
        for (;;) {
          while (lineQueue.length) yield lineQueue.shift()!;
          if (closed || controller.signal.aborted) return;
          await new Promise<void>((resolve) => (wake = resolve));
          wake = undefined;
        }
      })()
    : undefined;
  const deps: RunCommandDeps = {
    client,
    cwd: connection.folder,
    now: Date.now,
    stdout: (text) => emit(env.stdout, text),
    stderr: (text) => emit(env.stderr, text),
    style,
    interactive,
    ask,
    readStdin: env.readStdin,
    lines,
    signal: controller.signal,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    continueConversation: (request) => env.continueConversation(request, connection.baseUrl),
    followIO: (ioStyle, isInteractive): FollowIO => ({
      write: (text) => emit(env.stdout, text),
      note: (text) => emit(env.stderr, text),
      style: ioStyle,
      interactive: isInteractive,
    }),
  };
  try {
    const running = runRunCommand(name, connection.rest, deps);
    return await (name === 'follow' ? running : Promise.race([running, interrupted]));
  } catch (error) {
    if (error instanceof RunCommandError) {
      env.stderr.write(`codoptic: ${error.message}\n`);
      return error.exitCode;
    }
    throw error;
  } finally {
    process.removeListener('SIGINT', interruptHook ?? (() => undefined));
    rl?.close();
  }
}
