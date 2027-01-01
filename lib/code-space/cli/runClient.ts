/**
 * A thin client over the run routes the Runs page uses: the board (every run with what it waits for), one run, its event
 * stream, steering, stopping and answering approvals. No new route is needed for any of it. Requests from here do not
 * send `x-codoptic-client: headless`, so the server does not treat the terminal as the owner of a run it did not start.
 */
import { IN_PROCESS_ORIGIN } from './inProcessFetch';
import { EXIT, isLocalServerUrl } from './exec';
import { TERMINAL_APPROVAL_HEADER, readTerminalApprovalSecret } from '../../security/terminalApproval';

export const CLIENT_HEADER = { 'x-codoptic-client': 'terminal' } as const;

export interface BoardApproval {
  id: string;
  tool: string;
  input: string;
  /** What "for this run" would cover: this website, this exact action, or nothing. */
  forRun: 'site' | 'action' | 'no';
  /** Set up on the Mac first, from the conversation in Code. A terminal can only decline it. */
  atMac: boolean;
  /** Trust or MCP server question, answered in Codoptic. A terminal can only decline it. */
  inCodoptic?: boolean;
}

/** A run as the board route returns it. Only the fields the terminal commands read are typed. */
export interface BoardRun {
  runId: string;
  sessionId: string;
  projectRoot: string;
  projectName: string;
  name?: string;
  title: string;
  mode: string;
  state: string;
  needsLook?: boolean;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  live: boolean;
  wake?: { reason?: string; dueAt?: number };
  approvals: BoardApproval[];
}

/** An error the caller prints as it is. The exit code is the one exec.ts uses for it. */
export class RunCommandError extends Error {
  constructor(
    message: string,
    readonly exitCode: number = EXIT.failed,
  ) {
    super(message);
  }
}

export interface RunClientOptions {
  baseUrl: string;
  fetch: typeof fetch;
  headers: () => Record<string, string>;
}

/** What a terminal or editor is told when the Settings switch is off (V4 point 1). The run keeps waiting. */
export const APPROVE_OFF_MESSAGE = (baseUrl: string) =>
  `Approving from here is off. Turn on 'Approve from the terminal and editors' in Settings, once: ${baseUrl}/settings`;

export const APPROVE_REFUSED_MESSAGE = (baseUrl: string) =>
  `The server refused this approval. Turn 'Approve from the terminal and editors' off and on again in Settings, then try again: ${baseUrl}/settings`;

export const NO_SERVER_HELP = 'Start Codoptic first: run npm run dev (or npm start) in the Codoptic folder, then try again.';

export class RunClient {
  constructor(private readonly options: RunClientOptions) {}

  get baseUrl(): string {
    return this.options.baseUrl;
  }

  /** Refuses before anything is asked of the person when the Settings switch is off: no secret here means no approval can be sent. */
  assertApprovalSwitchOn(): void {
    if (!readTerminalApprovalSecret()) throw new RunCommandError(APPROVE_OFF_MESSAGE(this.options.baseUrl), EXIT.approval);
  }

  /** The request with the token, or a RunCommandError when no server answered. */
  async request(route: string, init: RequestInit = {}): Promise<Response> {
    const headers = { ...CLIENT_HEADER, ...this.options.headers(), ...(init.headers as Record<string, string> | undefined) };
    try {
      return await this.options.fetch(`${this.options.baseUrl}${route}`, { ...init, headers });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new RunCommandError(`No Codoptic server answered at ${this.options.baseUrl} (${reason}). ${NO_SERVER_HELP}`, EXIT.connection);
    }
  }

  async json<T>(route: string, init?: RequestInit): Promise<T> {
    const response = await this.request(route, init);
    if (!response.ok) throw await refusal(response);
    return (await response.json()) as T;
  }

  /** The board's runs. With a session id, every run of that conversation (not only the newest ones). */
  async board(sessionId?: string): Promise<BoardRun[]> {
    const query = sessionId ? `?session=${encodeURIComponent(sessionId)}` : '';
    const body = await this.json<{ runs?: BoardRun[] }>(`/api/code-space/board${query}`);
    return body.runs ?? [];
  }

  /**
   * One run with its approvals, and nothing else of the board. The board reads every run on this Mac, which took over 100 ms
   * with 2,000 runs (V4 point 6); a command that names a run reads that run alone.
   */
  async runOnly(runId: string): Promise<BoardRun> {
    const body = await this.json<{ run: Omit<BoardRun, 'approvals'>; approvals?: BoardApproval[] }>(`/api/code-space/runs/${encodeURIComponent(runId)}?summary=0`);
    return { ...body.run, approvals: body.approvals ?? [] } as BoardRun;
  }

  async run(runId: string): Promise<{ live: boolean; state: string }> {
    const body = await this.json<{ run: { live: boolean; state: string } }>(`/api/code-space/runs/${encodeURIComponent(runId)}?summary=0`);
    return body.run;
  }

  /** The event stream. It never closes on its own while the run is live, so the caller reads until a terminal event. */
  async stream(runId: string, lastEventId: string | undefined, signal: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (lastEventId) headers['Last-Event-ID'] = lastEventId;
    const response = await this.request(`/api/code-space/runs/${encodeURIComponent(runId)}/stream`, { headers, signal });
    if (!response.ok || !response.body) throw await refusal(response);
    return response;
  }

  async steer(runId: string, text: string, mode: 'queue' | 'interrupt'): Promise<{ waitingForApproval: boolean }> {
    const body = await this.json<{ waitingForApproval?: boolean }>(`/api/code-space/runs/${encodeURIComponent(runId)}/steer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, mode }),
    });
    return { waitingForApproval: body.waitingForApproval === true };
  }

  async cancel(runId: string): Promise<boolean> {
    const body = await this.json<{ aborted?: boolean }>(`/api/code-space/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' });
    return body.aborted === true;
  }

  /** Approve (scope once, or for this run) or decline one parked call. Returns the server's refusal as an error. */
  async decide(toolCallId: string, decision: { approve: true; scope: 'once' | 'session' } | { approve: false; reason: string }): Promise<void> {
    const route = `/api/code-space/tool-calls/${encodeURIComponent(toolCallId)}/${decision.approve ? 'approve' : 'reject'}`;
    const body = decision.approve ? { scope: decision.scope } : { reason: decision.reason };
    if (!decision.approve) {
      // Declining needs the token only: it grants nothing (V4 point 1).
      await this.json(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return;
    }
    // Approving needs the terminal secret, which exists only while the person has the Settings switch on.
    const secret = readTerminalApprovalSecret();
    const response = await this.request(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(secret ? { [TERMINAL_APPROVAL_HEADER]: secret } : {}) },
      body: JSON.stringify(body),
    });
    if (response.status === 403) {
      // No secret on this machine means the switch is off; a secret the server refused means it is out of date.
      throw new RunCommandError(secret ? APPROVE_REFUSED_MESSAGE(this.options.baseUrl) : APPROVE_OFF_MESSAGE(this.options.baseUrl), EXIT.approval);
    }
    if (!response.ok) throw await refusal(response);
  }
}

/** The server's own words for a refusal, with the exit code for that kind of refusal. */
async function refusal(response: Response): Promise<RunCommandError> {
  const detail = await response.json().then((body: { error?: unknown }) => (typeof body.error === 'string' ? body.error : ''), () => '');
  if (response.status === 401 || response.status === 403) return new RunCommandError('The server refused the request. Check CODOPTIC_API_TOKEN or the token file.', EXIT.connection);
  if (response.status === 404) return new RunCommandError(detail || 'That was not found. It may have been deleted.', EXIT.usage);
  if (response.status === 409) return new RunCommandError(detail || 'That is no longer waiting for an answer.', EXIT.failed);
  return new RunCommandError(`The server returned ${response.status}${detail ? `: ${detail}` : ''}`, EXIT.connection);
}

/** True for the address of a server this machine runs. An in-process address is never a network server. */
export function isThisMachine(baseUrl: string): boolean {
  return baseUrl === IN_PROCESS_ORIGIN || isLocalServerUrl(baseUrl);
}
