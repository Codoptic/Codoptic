import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http, { type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { McpError } from './errors';
import { discoverAuthServer, type AuthServerFacts } from './oauthMetadata';

/**
 * OAuth for remote MCP servers (MCP audit F12, F14). The SDK does discovery, PKCE and the token exchange; this file
 * supplies the loopback redirect and the storage. The redirect listens on 127.0.0.1 at an ephemeral port, accepts one
 * callback, and checks the state value: it is single use and expires after five minutes. Tokens are stored outside the
 * repository, in a file readable only by the user, and are never shown to the model or written to a log.
 */

export const OAUTH_TTL_MS = 5 * 60_000;
const CALLBACK_PATH = '/callback';

interface StoredEntry {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  /** The scope a 403 insufficient_scope asked for. Set until the next sign-in succeeds. */
  askedScope?: string;
}

export function mcpTokenStorePath(): string {
  return process.env.CODOPTIC_MCP_TOKEN_STORE || path.join(os.homedir(), '.codoptic', 'mcp-tokens.json');
}

/** The scopes of the configuration and any scope a 403 asked for, as one space-separated list. Undefined when there are none. */
export function unionScopes(...lists: Array<string | undefined>): string | undefined {
  const parts = new Set(lists.flatMap((list) => (list ?? '').split(' ')).filter(Boolean));
  return parts.size ? [...parts].join(' ') : undefined;
}

/** Keyed by a hash of the workspace root and the server name, so one server's tokens never serve another. */
export function tokenKey(root: string, serverName: string): string {
  return `${createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 16)}:${serverName}`;
}

export class TokenStore {
  constructor(private readonly file: string) {}

  async read(key: string): Promise<StoredEntry> {
    const all = await this.readAll();
    return all[key] ?? {};
  }

  async update(key: string, patch: StoredEntry): Promise<void> {
    const all = await this.readAll();
    all[key] = { ...all[key], ...patch };
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(all), { mode: 0o600 });
    await fs.rename(temp, this.file);
  }

  async clear(key: string): Promise<void> {
    const all = await this.readAll();
    delete all[key];
    await fs.writeFile(this.file, JSON.stringify(all), { mode: 0o600 }).catch(() => undefined);
  }

  private async readAll(): Promise<Record<string, StoredEntry>> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, StoredEntry>) : {};
    } catch {
      return {};
    }
  }
}

interface PendingState {
  value: string;
  createdAt: number;
  used: boolean;
}

export class LoopbackOAuthProvider implements OAuthClientProvider {
  readonly clientMetadata: OAuthClientMetadata;
  private pending?: PendingState;
  private verifier?: string;
  authorizationUrl?: URL;

  constructor(
    private readonly store: TokenStore,
    private readonly key: string,
    readonly redirectUrl: URL,
    private readonly now: () => number = Date.now,
    /** From the configuration: a pre-registered client, and the scope the person set. */
    private readonly settings: { clientId?: string; scope?: string } = {},
  ) {
    this.clientMetadata = {
      client_name: 'Codoptic',
      redirect_uris: [redirectUrl.toString()],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(settings.scope ? { scope: settings.scope } : {}),
    };
  }

  /** A fresh state value for each authorization. It expires after the TTL and is consumed by one callback. */
  state(): string {
    if (!this.pending || this.pending.used || this.now() - this.pending.createdAt > OAUTH_TTL_MS) {
      this.pending = { value: randomBytes(32).toString('base64url'), createdAt: this.now(), used: false };
    }
    return this.pending.value;
  }

  /** Whether this is the state issued for the current authorization. Does not consume it, so a wrong guess cannot use it up. */
  stateMatches(value: string): boolean {
    const pending = this.pending;
    if (!pending || pending.used) return false;
    if (this.now() - pending.createdAt > OAUTH_TTL_MS) return false;
    if (pending.value.length !== value.length) return false;
    let difference = 0;
    for (let index = 0; index < value.length; index += 1) difference |= pending.value.charCodeAt(index) ^ value.charCodeAt(index);
    return difference === 0;
  }

  /** Checks a callback's state. Single use: a second callback with the same state is refused. */
  consumeState(value: string): boolean {
    const pending = this.pending;
    if (!pending || pending.used) return false;
    if (this.now() - pending.createdAt > OAUTH_TTL_MS) return false;
    if (pending.value.length !== value.length) return false;
    let difference = 0;
    for (let index = 0; index < value.length; index += 1) difference |= pending.value.charCodeAt(index) ^ value.charCodeAt(index);
    if (difference !== 0) return false;
    pending.used = true;
    return true;
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    if (this.settings.clientId) return { client_id: this.settings.clientId };
    return (await this.store.read(this.key)).client;
  }

  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    // A pre-registered client is the configuration's to keep, so nothing is stored for it.
    if (this.settings.clientId) return;
    await this.store.update(this.key, { client: info });
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return (await this.store.read(this.key)).tokens;
  }

  /** A sign-in that succeeded has what the server asked for, so the asked scope is cleared. */
  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.store.update(this.key, { tokens, askedScope: undefined });
  }

  /** A 403 insufficient_scope: the stored token does not carry the scope, so the person must sign in again for that scope. */
  async markInsufficientScope(scope: string): Promise<void> {
    await this.store.update(this.key, { tokens: undefined, askedScope: scope.slice(0, 512) });
  }



  redirectToAuthorization(authorizationUrl: URL): void {
    this.authorizationUrl = authorizationUrl;
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.verifier = codeVerifier;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new McpError('mcp_oauth_state', 'no code verifier is stored for this authorization');
    return this.verifier;
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    if (scope === 'all' || scope === 'tokens') await this.store.update(this.key, { tokens: undefined });
    if (scope === 'all' || scope === 'client') await this.store.update(this.key, { client: undefined });
  }
}

export interface LoopbackAuthorization {
  /** The address the user's browser opens to approve the server. Shown to the user; never opened by the agent. */
  authorizationUrl: string;
  /** Resolves when the callback is accepted and the token exchange succeeds, and rejects on timeout or a bad callback. */
  complete: Promise<void>;
  /** Stops the listener at once, for a cancelled or abandoned authorization. */
  cancel: () => void;
}

export interface LoopbackAuthorizationOptions {
  serverUrl: string;
  store: TokenStore;
  key: string;
  fetchFn?: FetchLike;
  now?: () => number;
  ttlMs?: number;
  /** A client the server knows already (oauth.clientId in the configuration). No registration is attempted. */
  clientId?: string;
  /** A fixed port for the redirect (oauth.callbackPort), for a server that only accepts a registered redirect. */
  callbackPort?: number;
  /** The scope to ask for: the configured one plus any scope a 403 asked for. */
  scope?: string;
}

/**
 * Starts an authorization for one remote server. The returned address is for the user to open. The listener closes
 * after the single callback, or after the TTL.
 */
export async function startLoopbackAuthorization(options: LoopbackAuthorizationOptions): Promise<LoopbackAuthorization> {
  const ttl = options.ttlMs ?? OAUTH_TTL_MS;
  const fetchFn = options.fetchFn;
  let resolveCallback!: (value: { code: string; state: string; iss: string | null }) => void;
  let rejectCallback!: (error: Error) => void;
  const callback = new Promise<{ code: string; state: string; iss: string | null }>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });
  // close() rejects this promise. When discovery fails or the server is already authorised, nothing awaits it, and an
  // unobserved rejection crashes a Node server. The `complete` task below still awaits it and sees the rejection.
  callback.catch(() => undefined);
  // Set once the provider exists, below. A request that arrives before then has no state to match and is refused.
  const active: { provider?: LoopbackOAuthProvider; facts?: AuthServerFacts | null } = {};
  const server: Server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== CALLBACK_PATH) {
      response.writeHead(404).end();
      return;
    }
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const error = url.searchParams.get('error');
    if (!state || (!code && !error)) {
      response.writeHead(400, { 'content-type': 'text/plain' }).end('The authorisation response is incomplete.');
      return;
    }
    // The state is checked here, before the single callback is spent. A program or page that sends a wrong state first used to
    // end the authorisation (QA pass 3 X-12); now it is refused with a 400 and the real callback can still arrive until the time limit.
    if (!active.provider?.stateMatches(state)) {
      response.writeHead(400, { 'content-type': 'text/plain' }).end('The authorisation response does not match this request.');
      return;
    }
    // RFC 9207: when the server says it sends `iss`, the value must be its issuer, checked on errors too. A mismatch is refused
    // before the code is spent, the same as a wrong state.
    const iss = url.searchParams.get('iss');
    const facts = active.facts;
    const issProblem = facts?.issParameter && iss === null ? 'the authorisation response has no issuer, which this server sends' : facts?.issuer && iss !== null && iss !== facts.issuer ? 'the authorisation response comes from a different issuer' : null;
    if (issProblem) {
      response.writeHead(400, { 'content-type': 'text/plain' }).end('The authorisation response does not match this request.');
      return;
    }
    if (error) {
      response.writeHead(200, { 'content-type': 'text/plain' }).end('Authorisation was not granted. You can close this tab and return to Codoptic.');
      rejectCallback(new McpError('mcp_oauth_denied', `the server did not grant access: ${error.replace(/[^A-Za-z0-9_. -]/g, '').slice(0, 60)}`));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain' }).end('Authorisation received. You can close this tab and return to Codoptic.');
    resolveCallback({ code: code ?? '', state, iss });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.callbackPort ?? 0, '127.0.0.1', () => resolve());
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new McpError('mcp_callback_port_busy', `the callback port ${options.callbackPort} is already in use: free it, or change oauth.callbackPort`);
    }
    throw error;
  }
  const port = (server.address() as { port: number }).port;
  const redirect = new URL(`http://127.0.0.1:${port}${CALLBACK_PATH}`);
  const provider = new LoopbackOAuthProvider(options.store, options.key, redirect, options.now, { clientId: options.clientId, scope: options.scope });
  active.provider = provider;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    server.close();
    rejectCallback(new McpError('mcp_oauth_expired', 'the authorisation was cancelled or timed out'));
  };
  const timer = setTimeout(close, ttl);
  timer.unref();

  // A discovery failure must not leave the listener open: close it and clear the timer before the error goes up (audit F14).
  let first: Awaited<ReturnType<typeof auth>>;
  try {
    first = await auth(provider, { serverUrl: options.serverUrl, scope: options.scope, fetchFn });
  } catch (error) {
    clearTimeout(timer);
    close();
    throw error;
  }
  if (first === 'AUTHORIZED') {
    clearTimeout(timer);
    close();
    return { authorizationUrl: '', complete: Promise.resolve(), cancel: () => undefined };
  }
  if (!provider.authorizationUrl) {
    clearTimeout(timer);
    close();
    throw new McpError('mcp_oauth_state', 'the server did not provide an authorisation address');
  }
  active.facts = await discoverAuthServer(options.serverUrl, fetchFn ?? fetch);

  const complete = (async () => {
    try {
      const { code, state } = await callback;
      if (!provider.consumeState(state)) throw new McpError('mcp_oauth_state', 'the authorisation response does not match this request');
      const outcome = await auth(provider, { serverUrl: options.serverUrl, authorizationCode: code, scope: options.scope, fetchFn });
      if (outcome !== 'AUTHORIZED') throw new McpError('mcp_oauth_failed', 'the token exchange did not complete');
    } finally {
      clearTimeout(timer);
      if (!closed) {
        closed = true;
        server.close();
      }
    }
  })();
  complete.catch(() => undefined);

  return { authorizationUrl: provider.authorizationUrl.toString(), complete, cancel: close };
}
