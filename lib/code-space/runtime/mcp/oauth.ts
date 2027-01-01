import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http, { type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { auth } from '@modelcontextprotocol/client';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthDiscoveryState, OAuthTokens } from '@modelcontextprotocol/client';
import type { OAuthClientProvider } from '@modelcontextprotocol/client';
import type { FetchLike } from '@modelcontextprotocol/client';
import { McpError } from './errors';
import { discoverAuthServer, type AuthServerFacts } from './oauthMetadata';
import { SecretKeychain } from './keychain';
import { keychainKeyProvider, type Cipher } from './secretVault';
import { withFileLock } from '../fileLock';
import { createPinnedFetch } from './ssrf';

/**
 * OAuth for remote MCP servers (MCP audit F12, F14). The SDK does discovery, PKCE and the token exchange; this file
 * supplies the loopback redirect and the storage. The redirect listens on 127.0.0.1 at an ephemeral port, accepts one
 * callback, and checks the state value: it is single use and expires after five minutes. Tokens are stored outside the
 * repository, in a file readable only by the user, and are never shown to the model or written to a log.
 */

export const OAUTH_TTL_MS = 5 * 60_000;
const CALLBACK_PATH = '/callback';

interface StoredEntry {
  /** The authorisation server these credentials belong to. Another issuer never sees them, and a write for another issuer replaces them. */
  issuer?: string;
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  /** A named secret a server header refers to, as {secret:NAME} in mcp.json. Kept in the same file as sign-ins. */
  secret?: string;
  /** The scope a 403 insufficient_scope asked for. Set until the next sign-in succeeds. */
  askedScope?: string;
  /** The address the sign-in was made for. A folder sign-in is moved over only for the same address (signInKey.ts). */
  serverUrl?: string;
  /** When the access token ends, as epoch milliseconds, from the server's expires_in when the sign-in was saved (round six W6.4). */
  expiresAt?: number;
}

export function mcpTokenStorePath(): string {
  return process.env.CODOPTIC_MCP_TOKEN_STORE || path.join(os.homedir(), '.codoptic', 'mcp-tokens.json');
}

/**
 * The store the app uses. The Keychain is used only for the real default location: a test that names its own file, or runs under
 * vitest, never reaches the person's Keychain.
 */
export function defaultTokenStore(): TokenStore {
  const real = !process.env.CODOPTIC_MCP_TOKEN_STORE && !process.env.VITEST;
  return new TokenStore(mcpTokenStorePath(), real && SecretKeychain.available() ? keychainKeyProvider(new SecretKeychain()) : null);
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

/**
 * Where sign-ins and named secrets live: one JSON file, mode 0600. With a Keychain key, each entry is sealed (see secretVault.ts).
 * Without one the file holds the entries as they are, as before. Every change is read, changed and written under the file lock,
 * and an encrypted write is read back before it replaces the file.
 */
export class TokenStore {
  constructor(
    private readonly file: string,
    private readonly keyProvider: ((hasSealed: boolean) => Promise<Cipher>) | null = null,
  ) {}

  backend(): 'keychain' | 'file' {
    return this.keyProvider ? 'keychain' : 'file';
  }

  /** Every key held, for a sweep that removes a server's sign-ins. Secrets are keys too; a caller matches only the form it wants. */
  async keys(): Promise<string[]> {
    return Object.keys(await this.readAll());
  }

  async read(key: string): Promise<StoredEntry> {
    const all = await this.readAll();
    return all[key] ?? {};
  }

  async update(key: string, patch: StoredEntry): Promise<void> {
    await withFileLock(this.file, async () => {
      const all = await this.readAll();
      all[key] = { ...all[key], ...patch };
      await this.writeAll(all);
    });
  }

  async clear(key: string): Promise<void> {
    await withFileLock(this.file, async () => {
      const all = await this.readAll();
      delete all[key];
      await this.writeAll(all);
    });
  }

  private async readRaw(): Promise<Record<string, unknown>> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  private async readAll(): Promise<Record<string, StoredEntry>> {
    const raw = await this.readRaw();
    if (!this.keyProvider) return raw as Record<string, StoredEntry>;
    const sealed = Object.values(raw).some((value) => typeof value === 'string');
    // Nothing sealed: nothing to open, so the Keychain is not touched (listing servers must not create or prompt for a key).
    if (!sealed) return raw as Record<string, StoredEntry>;
    const cipher = await this.keyProvider(true);
    const out: Record<string, StoredEntry> = {};
    for (const [account, value] of Object.entries(raw)) {
      // An object is an entry from before the file was sealed: it is sealed on the next write.
      out[account] = typeof value === 'string' ? (JSON.parse(cipher.open(account, value)) as StoredEntry) : (value as StoredEntry);
    }
    return out;
  }

  private async writeAll(all: Record<string, StoredEntry>): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const hasSealed = Object.values(await this.readRaw()).some((value) => typeof value === 'string');
    const cipher = this.keyProvider ? await this.keyProvider(hasSealed) : null;
    const body: Record<string, unknown> = {};
    for (const [account, entry] of Object.entries(all)) body[account] = cipher ? cipher.seal(account, JSON.stringify(entry)) : entry;
    const temp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(body), { mode: 0o600 });
    if (cipher) {
      // Read back before the old file is replaced: every entry must open to what was written.
      const back = JSON.parse(await fs.readFile(temp, 'utf8')) as Record<string, string>;
      for (const [account, entry] of Object.entries(all)) {
        if (JSON.stringify(JSON.parse(cipher.open(account, back[account] ?? ''))) !== JSON.stringify(entry)) {
          await fs.rm(temp, { force: true });
          throw new McpError('mcp_secret_failed', 'the sign-ins were not written back correctly; the file was left as it was');
        }
      }
    }
    await fs.rename(temp, this.file);
  }
}

interface PendingState {
  value: string;
  createdAt: number;
  used: boolean;
}

/**
 * The authorisation server's identity for a remote server, found once per provider. Falls back to the server's own origin when the
 * server publishes no metadata, so a token is still kept for one place only.
 */
/**
 * The server's issuer. `null` means unknown: discovery failed, so nothing stored may be hidden or cleared. A server that answers with
 * no metadata is taken to be its own origin.
 */
export function issuerIdentity(serverUrl: string, fetchFn?: FetchLike): () => Promise<string | null> {
  let found: Promise<string | null> | undefined;
  return () => {
    found ??= discoverAuthServer(serverUrl, fetchFn ?? createPinnedFetch({}), true).then(
      (facts) => facts?.issuer ?? new URL(serverUrl).origin,
      () => null,
    );
    return found;
  };
}

export class LoopbackOAuthProvider implements OAuthClientProvider {
  readonly clientMetadata: OAuthClientMetadata;
  private pending?: PendingState;
  private verifier?: string;
  /** The authorisation server found during discovery, kept for the redirect so the callback's issuer can be checked (RFC 9207). */
  private discovery?: OAuthDiscoveryState;
  authorizationUrl?: URL;

  constructor(
    private readonly store: TokenStore,
    private readonly key: string,
    readonly redirectUrl: URL,
    private readonly now: () => number = Date.now,
    /** From the configuration: a pre-registered client, and the scope the person set. `issuerOf` names the server's issuer. */
    private readonly settings: { clientId?: string; scope?: string; issuerOf?: () => Promise<string | null> } = {},
  ) {
    const metadata: OAuthClientMetadata & { application_type: 'native' } = {
      client_name: 'Codoptic',
      redirect_uris: [redirectUrl.toString()],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      // A desktop app that signs in through the browser on this machine (RFC 8252), not a web application.
      application_type: 'native',
      ...(settings.scope ? { scope: settings.scope } : {}),
    };
    this.clientMetadata = metadata;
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

  /** What is stored for this key, if it belongs to the server's current issuer. Anything from another issuer is not offered. */
  private async current(): Promise<StoredEntry> {
    const stored = await this.store.read(this.key);
    const issuer = await this.settings.issuerOf?.();
    // Unknown issuer (null): what is stored is offered, not hidden.
    return issuer && stored.issuer && stored.issuer !== issuer ? {} : stored;
  }

  /** A write for the current issuer. Credentials left from another issuer are removed first, never merged with these. */
  private async write(patch: StoredEntry): Promise<void> {
    const issuer = await this.settings.issuerOf?.();
    if (issuer) {
      const stored = await this.store.read(this.key);
      if (stored.issuer && stored.issuer !== issuer) await this.store.clear(this.key);
    }
    await this.store.update(this.key, { ...patch, ...(issuer ? { issuer } : {}) });
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    if (this.settings.clientId) return { client_id: this.settings.clientId };
    return (await this.current()).client;
  }

  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    // A pre-registered client is the configuration's to keep, so nothing is stored for it.
    if (this.settings.clientId) return;
    await this.write({ client: info });
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return (await this.current()).tokens;
  }

  /** A sign-in that succeeded has what the server asked for, so the asked scope is cleared. */
  async saveTokens(tokens: OAuthTokens): Promise<void> {
    const expiresAt = typeof tokens.expires_in === 'number' && Number.isFinite(tokens.expires_in) ? Date.now() + tokens.expires_in * 1000 : undefined;
    await this.write({ tokens, askedScope: undefined, expiresAt });
  }

  /**
   * When a stored sign-in ends, and whether it can be renewed without the person (it has a refresh token). Undefined when no sign-in
   * is stored or the server did not say how long it lasts. Read before a run, so a sign-in about to end is said so (audit F9).
   */
  async signInEnds(): Promise<{ at: number; renewable: boolean } | undefined> {
    const stored = await this.current();
    if (!stored.tokens || stored.expiresAt === undefined) return undefined;
    return { at: stored.expiresAt, renewable: typeof stored.tokens.refresh_token === 'string' && stored.tokens.refresh_token !== '' };
  }

  /** A 403 insufficient_scope: the stored token does not carry the scope, so the person must sign in again for that scope. */
  async markInsufficientScope(scope: string): Promise<void> {
    await this.write({ tokens: undefined, askedScope: scope.slice(0, 512) });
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
  /** Kept in memory with the verifier: it lives only for this one authorisation, so it is never stored on disk. */
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovery = state;
  }
  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovery;
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    if (scope === 'all' || scope === 'tokens') await this.write({ tokens: undefined });
    if (scope === 'all' || scope === 'client') await this.write({ client: undefined });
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
  const provider = new LoopbackOAuthProvider(options.store, options.key, redirect, options.now, {
    clientId: options.clientId,
    scope: options.scope,
    issuerOf: issuerIdentity(options.serverUrl, fetchFn),
  });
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
    // A server that will not register a new app, and has no client id in the configuration, cannot be signed in to by Codoptic alone.
    if (!options.clientId && /registration|client_id|register/i.test(error instanceof Error ? error.message : '')) {
      throw new McpError('mcp_oauth_client_needed', 'this server does not let Codoptic register itself: enter the client id the server gives its apps as oauth.clientId in the server settings');
    }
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
      const { code, state, iss } = await callback;
      if (!provider.consumeState(state)) throw new McpError('mcp_oauth_state', 'the authorisation response does not match this request');
      const outcome = await auth(provider, { serverUrl: options.serverUrl, authorizationCode: code, iss: iss ?? undefined, scope: options.scope, fetchFn });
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
