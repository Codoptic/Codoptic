/**
 * What the editor server needs from a running Codoptic server: probe it, start a turn, answer an approval, and stop a run.
 * The HTTP version uses the routes the terminal commands use (RunClient, and the agent stream that codoptic exec reads).
 * Tests put a stub server behind the same routes.
 */
import { RunClient, RunCommandError } from '../../code-space/cli/runClient';

export type BackendFailure = 'down' | 'refused' | 'busy' | 'failed';

export class BackendError extends Error {
  constructor(
    readonly kind: BackendFailure,
    message: string,
  ) {
    super(message);
  }
}

/** The model and key a turn runs with. Read from this checkout's provider settings, as `codoptic exec` reads them. */
export interface TurnCreds {
  model: string;
  providerId: string;
  apiKey: string;
  endpoint?: string;
}

export type Decision = { approve: true; scope: 'once' | 'session' } | { approve: false; reason: string };

/** The run-scope rule of an approval, as the app's card reads it from the run's board. */
export type ApprovalScope = 'site' | 'action' | 'no';

export interface CodopticBackend {
  /** The run-scope rule the board gives an approval (site, action or no), or null when the board does not list it. */
  scopeOf(toolCallId: string): Promise<ApprovalScope | null>;
  /** Resolves when a server answers and accepts the token. Rejects with a BackendError otherwise. */
  probe(signal: AbortSignal): Promise<void>;
  /** Starts a turn and returns its event stream. Rejects with a BackendError (busy when the folder is in use). */
  startTurn(body: Record<string, unknown>, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  decide(toolCallId: string, decision: Decision): Promise<void>;
  cancel(runId: string): Promise<void>;
  creds(): Promise<TurnCreds>;
}

export interface HttpBackendOptions {
  baseUrl: string;
  fetch: typeof fetch;
  headers: () => Record<string, string>;
  creds: () => Promise<TurnCreds>;
}

/** The server's own words for a refusal, without its address or a token. */
async function detailOf(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' ? body.error.slice(0, 300) : '';
}

export function httpBackend(options: HttpBackendOptions): CodopticBackend {
  const client = new RunClient({ baseUrl: options.baseUrl, fetch: options.fetch, headers: options.headers });
  // decide and cancel only report what the server said; RunCommandError's exit code does not tell a refused token from a missing server.
  const asBackend = (error: unknown): BackendError => {
    if (error instanceof BackendError) return error;
    return new BackendError('failed', error instanceof RunCommandError || error instanceof Error ? error.message : String(error));
  };
  return {
    async probe(signal) {
      let response: Response;
      try {
        response = await options.fetch(`${options.baseUrl}/api/code-space/runs/active`, { headers: options.headers(), signal });
      } catch {
        if (signal.aborted) throw new BackendError('down', 'Codoptic did not answer in time.');
        throw new BackendError('down', 'No Codoptic server answered.');
      }
      await response.arrayBuffer().catch(() => undefined);
      if (response.status === 401 || response.status === 403) throw new BackendError('refused', 'The Codoptic server refused the API token.');
      if (!response.ok) throw new BackendError('failed', `The Codoptic server answered with status ${response.status}.`);
    },
    async startTurn(body, signal) {
      let response: Response;
      try {
        response = await options.fetch(`${options.baseUrl}/api/code-space/agent`, {
          method: 'POST',
          // A client that goes away takes its run with it (the server's lease), so a closed editor does not leave a run behind.
          headers: { 'Content-Type': 'application/json', 'x-codoptic-client': 'headless', ...options.headers() },
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        throw new BackendError('down', 'No Codoptic server answered.');
      }
      if (response.ok && response.body) return response.body;
      const detail = await detailOf(response);
      if (response.status === 409) throw new BackendError('busy', detail || 'Another run is using this folder. Wait for it to finish, or stop it, then send again.');
      if (response.status === 401 || response.status === 403) throw new BackendError('refused', 'The Codoptic server refused the API token.');
      throw new BackendError('failed', detail || `The Codoptic server returned ${response.status}.`);
    },
    async scopeOf(toolCallId) {
      try {
        const runs = await client.board();
        for (const run of runs) {
          const found = run.approvals.find((approval) => approval.id === toolCallId);
          if (found) return found.forRun;
        }
        return null;
      } catch {
        return null;
      }
    },
    async decide(toolCallId, decision) {
      try {
        await client.decide(toolCallId, decision);
      } catch (error) {
        throw asBackend(error);
      }
    },
    async cancel(runId) {
      try {
        await client.cancel(runId);
      } catch (error) {
        throw asBackend(error);
      }
    },
    creds: options.creds,
  };
}
