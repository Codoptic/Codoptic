/**
 * The health check as a command: `codoptic doctor` and `npm run doctor` both call runDoctor. It prints each check and
 * exits 1 when one failed, so a script can gate on it.
 *
 *   codoptic doctor                 checks, then one short request to each provider that has a key
 *   codoptic doctor --no-models     the same checks, without the provider requests (no model is asked anything)
 *   codoptic doctor --json          the report as JSON
 *
 * Nothing here prints a token, a key or a .env value. Only whether a token or a .env file was found is reported.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runHealthChecks, withoutAddresses, buildReport, type HealthReport, type HealthResult, type HealthStatus } from './index';
import { redactSecretText } from '@/lib/security/secrets';

export const DOCTOR_HELP = `Usage: codoptic doctor [--json] [--no-models]

Checks that Codoptic can run here: Node.js, the run store, Git, the shell sandbox, disk space, the API token,
that a Codoptic server answers, and the model providers.

With a running server, the check reads which providers it has keys for (no request is sent from the terminal). With no
server answering, each provider that has a key in this shell gets one short request, so it is charged a few tokens.
--no-models leaves the model checks out; the report then says so.

Options:
  --json        Print the report as JSON
  --no-models   Do not send any request to a model provider
  -h, --help    Show this help

Exit codes: 0 when no check failed (warnings are allowed), 1 when a check failed.`;

const MARK: Record<HealthStatus, string> = { ok: 'ok     ', warning: 'warning', failed: 'FAILED ' };
const SERVER_WAIT_MS = 5_000;

export type DoctorArgs = { ok: true; json: boolean; models: boolean } | { ok: false; help: true } | { ok: false; error: string };

export function parseDoctorArgs(argv: string[]): DoctorArgs {
  let json = false;
  let models = true;
  for (const arg of argv) {
    if (arg === '--json') json = true;
    else if (arg === '--no-models') models = false;
    else if (arg === '-h' || arg === '--help') return { ok: false, help: true };
    else return { ok: false, error: `Unknown option ${arg}. Run codoptic doctor --help.` };
  }
  return { ok: true, json, models };
}

export interface DoctorDeps {
  env: Record<string, string | undefined>;
  /** The folder the command was run from: a token file there is found too. */
  cwd: string;
  /** The checkout that holds Codoptic: its token file is found too, as the other commands find it. */
  checkoutRoot: string;
  fetch: typeof fetch;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Replaces the real checks. Tests use it so no provider or store is touched. */
  runChecks?: (models: boolean) => Promise<HealthReport>;
  /** Also check the server and token. On for the command; the same for npm run doctor. */
  serverBaseUrl?: string;
}

/** Where the API token comes from: the environment first, then the token file the server writes. Its value is never returned to a printer. */
export function findApiToken(env: Record<string, string | undefined>, cwd: string, checkoutRoot: string): { source: 'env' | 'file' | 'none'; token: string } {
  const pinned = env.CODOPTIC_API_TOKEN?.trim();
  if (pinned) return { source: 'env', token: pinned };
  const candidates = [env.CODOPTIC_API_TOKEN_FILE, path.join(cwd, '.codoptic-cache', 'api-token'), path.join(checkoutRoot, '.codoptic-cache', 'api-token')].filter((file): file is string => Boolean(file));
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const token = readFileSync(file, 'utf8').trim();
      if (token) return { source: 'file', token };
    } catch {
      // Unreadable is the same as missing for this check; the result says so.
    }
  }
  return { source: 'none', token: '' };
}

export function checkApiToken(found: { source: 'env' | 'file' | 'none' }): HealthResult {
  const base = { id: 'token', name: 'API token' };
  if (found.source === 'none') {
    return {
      ...base,
      status: 'failed',
      found: 'No API token was found. Codoptic and its command line need it; it is in the token file of the checkout or in CODOPTIC_API_TOKEN.',
      fix: 'Start Codoptic once so it writes the token file, or set CODOPTIC_API_TOKEN, then run the check again.',
    };
  }
  const where = found.source === 'env' ? 'CODOPTIC_API_TOKEN' : 'the token file of the checkout';
  return { ...base, status: 'ok', found: `An API token was found in ${where}. Its value is not shown.`, fix: null };
}

/** A server that answers, and accepts the token. A refused token is a failure: every command would be refused. */
export async function checkServer(baseUrl: string, token: string, fetcher: typeof fetch): Promise<HealthResult> {
  const base = { id: 'server', name: 'Codoptic server' };
  try {
    const response = await fetcher(`${baseUrl}/api/code-space/runs/active`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(SERVER_WAIT_MS),
    });
    await response.arrayBuffer().catch(() => undefined);
    if (response.status === 401 || response.status === 403) {
      // With no token in hand the server is asked with none; it makes its token on first use, so open the app once first.
      if (!token) return { ...base, status: 'failed', found: 'A Codoptic server answered, but no API token was sent because none was found.', fix: 'Open Codoptic in a browser once so it writes its token file, then run the check again.' };
      return { ...base, status: 'failed', found: 'A Codoptic server answered, but it refused the API token.', fix: 'Use the token of the running server: start Codoptic again so it writes a new token file, or correct CODOPTIC_API_TOKEN.' };
    }
    if (!response.ok) {
      return { ...base, status: 'failed', found: `A server answered with status ${response.status}, not Codoptic's run API.`, fix: 'Check that CODOPTIC_URL points at Codoptic, then run the check again.' };
    }
    return { ...base, status: 'ok', found: 'The Codoptic server answers and accepts the token.', fix: null };
  } catch {
    return { ...base, status: 'failed', found: 'No Codoptic server answered on this Mac.', fix: 'Start Codoptic with npm run dev or npm start, then run the check again.' };
  }
}

/**
 * Which model providers the running server has a key for. The server is asked by a read (GET), which names the providers
 * and sends them no request: a test request needs the browser, as the health route does. Null when the server does not
 * answer that way, so the check falls back to this shell and says where it looked.
 */
export async function askServerForProviders(baseUrl: string, token: string, fetcher: typeof fetch): Promise<HealthResult[] | null> {
  try {
    const response = await fetcher(`${baseUrl}/api/health/providers`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(SERVER_WAIT_MS),
    });
    if (!response.ok) return null;
    const json = (await response.json().catch(() => null)) as { providers?: unknown } | null;
    if (!json || !Array.isArray(json.providers)) return null;
    const configured = json.providers.filter((item): item is { id: string; label?: string } => Boolean(item) && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string');
    if (configured.length === 0) {
      return [{ id: 'providers', name: 'Model providers', status: 'warning', found: "No model provider has a key set in the running server's environment, so runs cannot reach a model.", fix: 'Add a key for at least one provider to the .env.local of the checkout, then restart Codoptic.' }];
    }
    return configured.map((item) => ({
      id: `provider:${item.id}`,
      name: `${item.label ?? item.id} model`,
      status: 'ok' as const,
      found: 'A key is set in the running server. This terminal check does not send it a test request; the browser check does.',
      fix: null,
    }));
  } catch {
    return null;
  }
}

function printText(results: HealthResult[], overall: HealthStatus, write: (text: string) => void): void {
  for (const result of results) {
    write(`[${MARK[result.status]}] ${result.name}\n`);
    write(`           ${result.found}\n`);
    if (result.fix) write(`           Fix: ${result.fix}\n`);
  }
  const summary = overall === 'ok' ? 'All checks passed.' : overall === 'warning' ? 'Passed with warnings.' : 'Some checks failed.';
  write(`\n${summary}\n`);
}

/** Loads the .env values the app would use, without overriding real environment values. Shared by both entry points. */
export async function loadProjectEnv(env: NodeJS.ProcessEnv): Promise<void> {
  const { codopticEnv } = await import('@/lib/agent/providers/keyPool');
  for (const [key, value] of Object.entries(codopticEnv())) {
    if (value !== undefined && env[key] === undefined) env[key] = value;
  }
}

export async function runDoctor(argv: string[], deps: DoctorDeps): Promise<number> {
  const parsed = parseDoctorArgs(argv);
  if (!parsed.ok) {
    if ('help' in parsed) {
      deps.stdout(`${DOCTOR_HELP}\n`);
      return 0;
    }
    deps.stderr(`codoptic: ${parsed.error}\n`);
    return 2;
  }
  let report: HealthReport;
  try {
    const found = findApiToken(deps.env, deps.cwd, deps.checkoutRoot);
    const serverBaseUrl = (deps.serverBaseUrl ?? deps.env.CODOPTIC_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const runChecks = deps.runChecks ?? ((models: boolean) => runHealthChecks(deps.env as NodeJS.ProcessEnv, { models }));
    const server = await checkServer(serverBaseUrl, found.token, deps.fetch);
    // The runs use the keys of the running server, not the ones of this shell. So with a server that accepts the token, the
    // providers are asked there; this shell's environment is only used when no server answers.
    const serverProviders = parsed.models && server.status === 'ok' && found.token ? await askServerForProviders(serverBaseUrl, found.token, deps.fetch) : null;
    const base = await runChecks(parsed.models && !serverProviders);
    const baseResults = serverProviders ? base.results.filter((result) => result.id !== 'providers') : base.results;
    const token = checkApiToken(found);
    // Every result is scrubbed here, whoever made it: a provider's error text can hold anything, and this is what gets printed.
    const clean = (result: HealthResult): HealthResult => ({
      ...result,
      found: withoutAddresses(redactSecretText(result.found, deps.env as NodeJS.ProcessEnv)),
      fix: result.fix === null ? null : withoutAddresses(redactSecretText(result.fix, deps.env as NodeJS.ProcessEnv)),
    });
    report = buildReport([...baseResults, ...(serverProviders ?? []), token, server].map(clean));
  } catch (error) {
    deps.stderr(`${error instanceof Error ? error.message : 'The health checks could not run.'}\n`);
    return 1;
  }
  if (parsed.json) deps.stdout(`${JSON.stringify(report, null, 2)}\n`);
  else printText(report.results, report.overall, deps.stdout);
  return report.overall === 'failed' ? 1 : 0;
}
