/**
 * The `codoptic` command line. `exec` runs one prompt headlessly, `sessions` lists the earlier ones and `rewind` undoes a run:
 *
 *   codoptic exec "fix the failing test"
 *   codoptic mcp --root <folder>      (diagram and run tools over MCP; runs need the Codoptic server)
 *   codoptic exec --mode ask --output-format json "where is auth handled?"
 *
 * It talks to a running Codoptic server (npm run dev or npm start). `codoptic exec --no-server` runs the task in this
 * process instead, with no server (for CI: docs/headless-ci.md). See `codoptic exec --help`.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, USAGE, parseExecArgs, parseSessionsArgs, runExec, type ExecOptions } from '../lib/code-space/cli/exec';
import { createInProcessFetch } from '../lib/code-space/cli/inProcessFetch';
import { formatSessions, lastRunFor, lastSessionFor, listSessions, rememberSession, sessionsFilePath } from '../lib/code-space/cli/lastSession';
import { askServerProviderSetup, chooseProvider, setUpProvider } from '../lib/code-space/cli/serverProvider';
import { getDefaultProvider } from '../lib/agent/providers';
import { parseRewindArgs, runRewind } from '../lib/code-space/cli/rewind';
import { TERMINAL_COMMANDS, runTerminalCommand } from '../lib/code-space/cli/runTerminal';
import { grantWorkspaceTrust } from '../lib/code-space/runtime/workspaceTrust';
import { loadProjectEnv, runDoctor } from '../lib/health/doctorCli';
import { configuredProviderIds } from '../lib/health/providers';
import { redactSecretText } from '../lib/security/secrets';
import { isLocalServerUrl } from '../lib/code-space/cli/exec';
import { resolveEvalCreds } from './agent-eval/lib/env';
import { authHeaders } from './agent-eval/lib/token';

/** The commands this file adds to the list: printed after the exec usage, so `codoptic --help` names them. */
const EXTRA_HELP = `       codoptic doctor [--json] [--no-models]    Check that Codoptic can run here (sends one request to each provider with a key unless --no-models)
       codoptic usage [--days N] [--json]        Token use and cost, as the Analytics page shows them
       codoptic export <session> [file] [--json]  Write one session's conversation to a file (no secrets)
       codoptic acp                              Run Codoptic as the agent inside an editor (Agent Client Protocol; the editor starts it)`;

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../..');

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

/** The server writes its token next to itself, so a command run from another folder looks in this checkout. */
function pointAtCheckoutToken(): void {
  const checkoutToken = path.join(REPO_ROOT, '.codoptic-cache', 'api-token');
  if (!process.env.CODOPTIC_API_TOKEN && !process.env.CODOPTIC_API_TOKEN_FILE && !existsSync(path.join(process.cwd(), '.codoptic-cache', 'api-token')) && existsSync(checkoutToken)) {
    process.env.CODOPTIC_API_TOKEN_FILE = checkoutToken;
  }
}

/** `codoptic mcp [--root <folder>]`: the diagram and run tools over stdio. Nothing else may be written to stdout. */
async function serveDiagrams(args: string[]): Promise<number> {
  const at = args.indexOf('--root');
  const root = path.resolve(at >= 0 && args[at + 1] ? args[at + 1]! : process.cwd());
  if (!existsSync(root)) {
    console.error(`codoptic mcp: there is no folder ${root}.`);
    return EXIT.usage;
  }
  // The run tools need the token the running server wrote; a client started from another folder finds it in this checkout.
  pointAtCheckoutToken();
  const { createDiagramServer } = await import('../lib/mcp-server/diagramServer');
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => process.stdin.once('end', resolve));
  await createDiagramServer(root).connect(transport);
  console.error(`codoptic mcp: diagrams and runs of ${root}`);
  await closed;
  return EXIT.ok;
}

/** Continues a finished conversation with one prompt, as `codoptic exec --session` does, with the provider credentials of this checkout. */
async function continueConversation(request: { sessionId: string; projectRoot: string; mode: string; prompt: string }, baseUrl: string): Promise<number> {
  let creds;
  try {
    creds = resolveEvalCreds(REPO_ROOT, process.env.CODOPTIC_PROVIDER ?? 'freerouter');
  } catch (error) {
    console.error(`codoptic: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT.usage;
  }
  const mode = request.mode === 'ask' || request.mode === 'plan' ? request.mode : 'code';
  const options: ExecOptions = {
    prompt: request.prompt, cwd: request.projectRoot, mode, outputFormat: 'text', baseUrl, sessionId: request.sessionId, continueLast: false, sessionNamed: true,
    maxToolCalls: undefined, timeoutSeconds: 1800, onApproval: 'fail', verbose: false, trustWorkspace: false, noServer: false, extraDirs: [], worktree: false,
  };
  let finishedRun = '';
  const code = await runExec(options, {
    fetch,
    onRun: (info) => void (finishedRun = info.runId),
    // Remembered when the run starts: the server may hold the conversation even if this connection breaks.
    onStart: ({ sessionId }) => rememberSession(sessionsFilePath(), options.cwd, sessionId, Date.now(), options.prompt),
    now: Date.now,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    headers: () => authHeaders(),
    creds,
  });
  if (code !== EXIT.connection && code !== EXIT.usage) await rememberSession(sessionsFilePath(), options.cwd, options.sessionId, Date.now(), options.prompt, finishedRun);
  return code;
}

/** `codoptic doctor`: the same checks as npm run doctor (lib/health/doctorCli.ts). */
async function doctorCommand(rest: string[]): Promise<number> {
  await loadProjectEnv(process.env);
  return runDoctor(rest, {
    env: process.env,
    cwd: process.cwd(),
    checkoutRoot: REPO_ROOT,
    fetch,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  });
}

/**
 * `codoptic acp`: an editor starts this and talks over standard input and output. Standard output carries only protocol
 * messages, so nothing is logged to it. The token goes to the server, so the address must be this machine, as elsewhere.
 */
async function serveEditor(rest: string[]): Promise<number> {
  if (rest.includes('-h') || rest.includes('--help')) {
    console.log('Usage: codoptic acp\n\nRuns Codoptic as an agent for an editor that speaks the Agent Client Protocol (for example Zed).\nThe editor starts this command. It needs the Codoptic server running (npm run dev or npm start).\nThe server address is CODOPTIC_URL, default http://127.0.0.1:3000; it must be this machine.');
    return EXIT.ok;
  }
  if (rest.length) {
    console.error(`codoptic: acp takes no options. Unknown: ${rest[0]}`);
    return EXIT.usage;
  }
  const baseUrl = (process.env.CODOPTIC_URL?.trim() || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  if (!isLocalServerUrl(baseUrl)) {
    console.error(`codoptic acp: ${baseUrl} is not this machine. The API token is sent to the server, so this is refused.`);
    return EXIT.usage;
  }
  pointAtCheckoutToken();
  const { runAcpServer } = await import('../lib/acp/server/run');
  return runAcpServer({
    baseUrl,
    fetch,
    headers: () => authHeaders(),
    creds: async () => {
      // The same rule as `codoptic exec`: this shell's CODOPTIC_PROVIDER, else the running server's own default.
      const setup = await askServerProviderSetup(baseUrl, authHeaders(), fetch);
      const creds = resolveEvalCreds(REPO_ROOT, chooseProvider(undefined, process.env.CODOPTIC_PROVIDER, setup ? setUpProvider(setup.defaultProvider, setup.configured) : null));
      return { model: creds.model, providerId: creds.providerId, apiKey: creds.apiKey, ...(creds.endpoint ? { endpoint: creds.endpoint } : {}) };
    },
    redact: (value) => redactSecretText(value, process.env),
    stdin: process.stdin,
    stdout: process.stdout,
  });
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'mcp') return serveDiagrams(rest);
  if (command === 'doctor') return doctorCommand(rest);
  if (command === 'acp') return serveEditor(rest);
  if (command && (TERMINAL_COMMANDS as readonly string[]).includes(command)) {
    pointAtCheckoutToken();
    return runTerminalCommand(command, { argv: rest, env: process.env, cwd: process.cwd(), stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, fetch, headers: () => authHeaders(), readStdin, continueConversation });
  }
  if (!command || command === '-h' || command === '--help') {
    console.log(`${USAGE}\n${EXTRA_HELP}`);
    return command ? EXIT.ok : EXIT.usage;
  }
  if (command === 'sessions') {
    const parsedSessions = parseSessionsArgs(rest, process.cwd());
    if (!parsedSessions.ok) {
      console.error(`codoptic: ${parsedSessions.error}`);
      return EXIT.usage;
    }
    const items = await listSessions(sessionsFilePath(), parsedSessions.all ? null : parsedSessions.cwd);
    process.stdout.write(parsedSessions.json ? `${JSON.stringify(items, null, 2)}\n` : formatSessions(items, parsedSessions.all, Date.now()));
    return EXIT.ok;
  }
  if (command === 'rewind') {
    const parsedRewind = parseRewindArgs(rest, process.env, process.cwd());
    if (!parsedRewind.ok) {
      console.error(`codoptic: ${parsedRewind.error}`);
      return EXIT.usage;
    }
    const rewind = parsedRewind.options;
    pointAtCheckoutToken();
    if (!rewind.runId) {
      const last = await lastRunFor(sessionsFilePath(), rewind.cwd);
      if (!last) {
        console.error(`codoptic: there is no earlier run for ${rewind.cwd}. Name one: codoptic rewind <run-id> (the run_id in codoptic exec --output-format json).`);
        return EXIT.usage;
      }
      rewind.runId = last;
    }
    return runRewind(rewind, { fetch, headers: () => authHeaders(), stdout: (text) => void process.stdout.write(text), stderr: (text) => void process.stderr.write(text) });
  }
  if (command !== 'exec') {
    console.error(`codoptic: unknown command "${command}". The available commands are: exec, sessions, rewind, runs, follow, send, answer, stop, approve, decline, completion, mcp, doctor, usage, export, acp.`);
    return EXIT.usage;
  }
  const stdin = rest.includes('-') ? await readStdin() : undefined;
  const parsed = parseExecArgs(rest, process.env, process.cwd(), stdin);
  if (!parsed.ok) {
    if ('help' in parsed) {
      console.log(USAGE);
      return EXIT.ok;
    }
    console.error(`codoptic: ${parsed.error}`);
    return EXIT.usage;
  }
  pointAtCheckoutToken();
  const { options } = parsed;
  if (!options.autonomy && process.env.CODOPTIC_AUTONOMY) options.autonomy = process.env.CODOPTIC_AUTONOMY;
  if (!existsSync(options.cwd)) {
    console.error(`codoptic: the folder ${options.cwd} does not exist.`);
    return EXIT.usage;
  }
  const sessionsFile = sessionsFilePath();
  if (options.continueLast) {
    const last = await lastSessionFor(sessionsFile, options.cwd);
    if (!last) {
      console.error(`codoptic: there is no earlier session for ${options.cwd}. Run codoptic exec "<prompt>" first, or name one with --session.`);
      return EXIT.usage;
    }
    options.sessionId = last;
  }
  let creds;
  try {
    // No --provider and none set in this shell: the running server's own default (freerouter when it does not say).
    // The server's own default, when it is set up there; otherwise the first provider it has a key for (never a provider it cannot use).
    const setup = options.noServer ? { defaultProvider: getDefaultProvider(), configured: configuredProviderIds(process.env) } : await askServerProviderSetup(options.baseUrl, authHeaders(), fetch);
    const provider = chooseProvider(options.provider, process.env.CODOPTIC_PROVIDER, setup ? setUpProvider(setup.defaultProvider, setup.configured) : null);
    creds = resolveEvalCreds(REPO_ROOT, provider);
  } catch (error) {
    console.error(`codoptic: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT.usage;
  }
  let finishedRun = '';
  const code = await runExec(options, {
    // --no-server answers the same routes in this process; the token is for a server, so none is sent.
    fetch: options.noServer ? createInProcessFetch() : fetch,
    onRun: (info) => void (finishedRun = info.runId),
    // Remembered when the run starts, so a run whose connection broke can still be continued with --continue.
    onStart: ({ sessionId }) => rememberSession(sessionsFile, options.cwd, sessionId, Date.now(), options.prompt),
    now: Date.now,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    headers: () => (options.noServer ? {} : authHeaders()),
    creds,
    // The person typed --trust-workspace, so this one question is theirs to answer. Only for the folder this run is in.
    grantTrust: async (tool, input) => {
      const root = typeof input.root === 'string' ? path.resolve(input.root) : '';
      const hash = typeof input.instructionHash === 'string' ? input.instructionHash : '';
      if (tool !== 'trust_workspace' || !hash || root !== path.resolve(options.cwd)) return;
      // Keep the per-file digests the question carried, so the next question can say which files changed since this approval.
      const digests = input.fileDigests && typeof input.fileDigests === 'object' ? (input.fileDigests as Record<string, string>) : undefined;
      await grantWorkspaceTrust(root, hash, digests);
    },
  });
  // The server holds the conversation under this id, so the next --continue in this folder can reuse it. A run that never reached the server has nothing to continue.
  if (code !== EXIT.connection && code !== EXIT.usage) await rememberSession(sessionsFile, options.cwd, options.sessionId, Date.now(), options.prompt, finishedRun);
  return code;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(`codoptic: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(EXIT.failed);
  },
);
