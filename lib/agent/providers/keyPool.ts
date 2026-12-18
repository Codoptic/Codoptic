/**
 * Numbered API-key pools with rotation, health tracking, and per-key concurrency.
 *
 * Keys come from `<PREFIX>`, `<PREFIX>_1` … `<PREFIX>_32` (the FreeRouter `.env` layout).
 * Each call starts at the next healthy slot (round robin), so load spreads across keys.
 *
 * Slot health rules (mirroring FreeRouter's own gateway failover):
 * - 401            → slot invalid for 30 minutes (a revoked key never blocks a run).
 * - 403            → slot benched for 10 minutes (scope or model not allowed on that key).
 * - 429            → slot benched for Retry-After (default 15 s, capped at 5 minutes).
 * - 5xx / network  → slot benched for 10 seconds.
 * - 400/404/413/422 → caller error; returned at once, other keys would fail the same way.
 *
 * Gateways such as FreeRouter reject bursts per key ("Too many concurrent or recent
 * requests for this key"), so every slot also has an in-flight cap; extra callers wait
 * for a free slot instead of failing.
 */
import { promises as fsp, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnvFile } from './envFile';
import type { RetryError } from './retry';

export const POOL_PREFIXES = {
  freerouter: ['FREE_ROUTER_API_KEY', 'FREEROUTER_API_KEY'],
  nvidia: ['NVIDIA_NIM_API_KEY', 'NVIDIA_API_KEY'],
  openrouter: ['OPEN_ROUTER_API_KEY', 'OPENROUTER_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'GOOGLE_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY', 'CLAUDE_API_KEY'],
  grok: ['XAI_API_KEY', 'GROK_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  foundry: ['FOUNDRY_API_KEY', 'AZURE_OPENAI_API_KEY', 'AZURE_AI_FOUNDRY_API_KEY'],
  local: ['LOCAL_MODEL_API_KEY'],
  matilda: ['MATILDA_API_KEY'],
  groq: ['GROQ_API_KEY'],
} as const satisfies Record<string, readonly string[]>;

export type PoolId = keyof typeof POOL_PREFIXES;

const MAX_SLOT_INDEX = 32;
const INVALID_MS = 30 * 60_000;
const FORBIDDEN_MS = 10 * 60_000;
const RATE_LIMIT_DEFAULT_MS = 15_000;
const RATE_LIMIT_CAP_MS = 5 * 60_000;
const TRANSIENT_MS = 10_000;

/* ------------------------------------------------------------------ env loading */

let fileEnvCache: Record<string, string> | null = null;

/**
 * Next.js loads `.env.local` into process.env for the server, but CLI scripts (tsx,
 * vitest) do not. Read the app's own env files once as a fallback layer; real
 * process.env values always win.
 */
export function codopticEnv(): Record<string, string | undefined> {
  if (!fileEnvCache) {
    fileEnvCache = {};
    // Unit tests must stay hermetic: never pick up real keys from .env.local unless a
    // live suite opts in with CODOPTIC_LOAD_ENV_FILES=1.
    const isTest = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
    if (isTest && process.env.CODOPTIC_LOAD_ENV_FILES !== '1') return { ...process.env };
    for (const file of ['.env', '.env.local']) {
      try {
        Object.assign(fileEnvCache, parseEnvFile(readFileSync(path.join(process.cwd(), file), 'utf8')));
      } catch {
        /* file absent */
      }
    }
  }
  return { ...fileEnvCache, ...process.env };
}

/** Test hook: forget the cached env files. */
export function resetEnvCache(): void {
  fileEnvCache = null;
}

/** Read `.env*` files from a target workspace (the repo being edited), lowest priority first. */
export async function loadWorkspaceEnv(root: string): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const file of ['.env', '.env.development', '.env.local', '.env.development.local']) {
    try {
      Object.assign(env, parseEnvFile(await fsp.readFile(path.join(root, file), 'utf8')));
    } catch {
      /* file absent */
    }
  }
  return env;
}

/** Collect every non-empty key for the given prefixes, in slot order, de-duplicated. */
export function collectPoolKeys(prefixes: readonly string[], env: Record<string, string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (value: string | undefined) => {
    const key = value?.trim().replace(/^['"]|['"]$/g, '');
    if (!key || seen.has(key) || /^(?:your|change|replace|xxx|<)/i.test(key) || key.endsWith('-api-key')) return;
    seen.add(key);
    out.push(key);
  };
  for (const prefix of prefixes) {
    push(env[prefix]);
    for (let i = 1; i <= MAX_SLOT_INDEX; i++) push(env[`${prefix}_${i}`]);
  }
  return out;
}

/* ------------------------------------------------------------------ pool */

interface Slot {
  key: string;
  index: number;
  invalidUntil: number;
  benchedUntil: number;
  inFlight: number;
  lastError?: string;
}

export interface KeyLease {
  key: string;
  slot: number;
  /** Report the outcome. Must be called exactly once; extra calls are ignored. */
  release(outcome?: LeaseOutcome): void;
}

export interface LeaseOutcome {
  status?: number;
  retryAfterMs?: number;
  error?: unknown;
}

export interface PoolSlotSnapshot {
  slot: number;
  fingerprint: string;
  state: 'healthy' | 'busy' | 'benched' | 'invalid';
  inFlight: number;
  retryInMs: number;
  lastError?: string;
}

export class KeyPoolExhaustedError extends Error implements RetryError {
  status: number;
  retryAfterMs?: number;
  code = 'key_pool_exhausted';
  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.name = 'KeyPoolExhaustedError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export class KeyPool {
  readonly id: string;
  readonly maxConcurrencyPerKey: number;
  private slots: Slot[];
  private cursor = 0;
  private waiters = new Set<() => void>();

  constructor(id: string, keys: string[], opts: { maxConcurrencyPerKey?: number } = {}) {
    this.id = id;
    this.maxConcurrencyPerKey = Math.max(1, opts.maxConcurrencyPerKey ?? 4);
    this.slots = keys.map((key, index) => ({ key, index: index + 1, invalidUntil: 0, benchedUntil: 0, inFlight: 0 }));
  }

  get size(): number {
    return this.slots.length;
  }

  keys(): string[] {
    return this.slots.map((s) => s.key);
  }

  /** Replace the key list while keeping health for keys that stay. */
  reconcile(keys: string[]): void {
    const byKey = new Map(this.slots.map((s) => [s.key, s]));
    this.slots = keys.map((key, index) => {
      const existing = byKey.get(key);
      // Keep the same object: in-flight leases hold it, and a copy would leave inFlight stuck above zero.
      if (existing) {
        existing.index = index + 1;
        return existing;
      }
      return { key, index: index + 1, invalidUntil: 0, benchedUntil: 0, inFlight: 0 };
    });
    this.cursor = this.cursor % Math.max(1, this.slots.length);
    this.wake();
  }

  snapshot(now = Date.now()): PoolSlotSnapshot[] {
    return this.slots.map((s) => ({
      slot: s.index,
      fingerprint: `${s.key.slice(0, 6)}…${s.key.slice(-2)}`,
      state: s.invalidUntil > now ? 'invalid' : s.benchedUntil > now ? 'benched' : s.inFlight >= this.maxConcurrencyPerKey ? 'busy' : 'healthy',
      inFlight: s.inFlight,
      retryInMs: Math.max(0, Math.max(s.invalidUntil, s.benchedUntil) - now),
      lastError: s.lastError,
    }));
  }

  /**
   * Wait for a usable slot. Throws KeyPoolExhaustedError when no key is configured or
   * every key is invalid (status 401), or when `maxWaitMs` passes (status 429).
   */
  async acquire(opts: { signal?: AbortSignal; maxWaitMs?: number; exclude?: Set<number> } = {}): Promise<KeyLease> {
    if (!this.slots.length) throw new KeyPoolExhaustedError(`No API keys configured for ${this.id}.`, 401);
    const deadline = Date.now() + (opts.maxWaitMs ?? 120_000);
    for (;;) {
      if (opts.signal?.aborted) throw abortError();
      const now = Date.now();
      const usable = this.slots.filter((s) => s.invalidUntil <= now && !opts.exclude?.has(s.index));
      if (!usable.length) {
        const any = this.slots.some((s) => s.invalidUntil <= now);
        const detail = this.slots.map((s) => `#${s.index}: ${s.lastError ?? 'invalid'}`).join('; ');
        throw new KeyPoolExhaustedError(
          any ? `Every remaining ${this.id} key was already tried for this request (${detail}).` : `Every ${this.id} key is invalid (${detail}).`,
          any ? 503 : 401,
        );
      }
      for (let i = 0; i < this.slots.length; i++) {
        const slot = this.slots[(this.cursor + i) % this.slots.length]!;
        if (slot.invalidUntil > now || slot.benchedUntil > now || opts.exclude?.has(slot.index)) continue;
        if (slot.inFlight >= this.maxConcurrencyPerKey) continue;
        this.cursor = (this.cursor + i + 1) % this.slots.length;
        slot.inFlight++;
        return this.lease(slot);
      }
      const nextFree = Math.min(...usable.map((s) => (s.benchedUntil > now ? s.benchedUntil - now : Number.POSITIVE_INFINITY)));
      const remaining = deadline - now;
      if (remaining <= 0) {
        throw new KeyPoolExhaustedError(
          `All ${this.id} keys are busy or rate limited.`,
          429,
          Number.isFinite(nextFree) ? nextFree : 2_000,
        );
      }
      await this.waitForChange(Math.min(remaining, Number.isFinite(nextFree) ? nextFree + 5 : 5_000, 5_000), opts.signal);
    }
  }

  private lease(slot: Slot): KeyLease {
    let released = false;
    return {
      key: slot.key,
      slot: slot.index,
      release: (outcome = {}) => {
        if (released) return;
        released = true;
        slot.inFlight = Math.max(0, slot.inFlight - 1);
        this.record(slot, outcome);
        this.wake();
      },
    };
  }

  private record(slot: Slot, outcome: LeaseOutcome): void {
    const now = Date.now();
    const status = outcome.status ?? statusOf(outcome.error);
    if (status === undefined && !outcome.error) {
      slot.lastError = undefined;
      return;
    }
    const message = errorMessage(outcome.error) ?? (status ? `HTTP ${status}` : 'error');
    slot.lastError = message.slice(0, 160);
    if (status === 401) {
      slot.invalidUntil = now + INVALID_MS;
    } else if (status === 403) {
      slot.benchedUntil = now + FORBIDDEN_MS;
    } else if (status === 429) {
      const wait = outcome.retryAfterMs ?? retryAfterOf(outcome.error) ?? RATE_LIMIT_DEFAULT_MS;
      slot.benchedUntil = now + Math.min(Math.max(wait, 1_000), RATE_LIMIT_CAP_MS);
    } else if (status === undefined || status >= 500 || status === 408) {
      if (isAbort(outcome.error)) return;
      // A stalled upstream model (no data before the timeout) says nothing about this key; benching
      // it would only delay the retry.
      if ((outcome.error as { timedOut?: boolean } | undefined)?.timedOut) return;
      slot.benchedUntil = now + TRANSIENT_MS;
    }
  }

  private wake(): void {
    const waiters = Array.from(this.waiters);
    this.waiters.clear();
    for (const fn of waiters) fn();
  }

  private waitForChange(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        reject(abortError());
      };
      const timer = setTimeout(done, Math.max(1, ms));
      this.waiters.add(done);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}

/* ------------------------------------------------------------------ rotation helper */

/** True when another key could plausibly succeed where this one failed. */
export function isRotatableFailure(err: unknown): boolean {
  if (isAbort(err)) return false;
  const status = statusOf(err);
  if (status === undefined) return true; // network / timeout
  return status === 401 || status === 403 || status === 408 || status === 429 || status >= 500;
}

/**
 * Run `fn` with a leased key, rotating to the next key on a rotatable failure. Each
 * key is tried at most once per call; when every key failed, the last error is thrown
 * so the caller's retry policy (backoff, fallback provider) can decide what is next.
 */
export async function withKeyRotation<T>(
  pool: KeyPool,
  fn: (key: string, slot: number) => Promise<T>,
  opts: { signal?: AbortSignal; maxWaitMs?: number; onRotate?: (info: { slot: number; error: unknown }) => void } = {},
): Promise<T> {
  const tried = new Set<number>();
  let lastError: unknown;
  while (tried.size < pool.size) {
    let lease: KeyLease;
    try {
      lease = await pool.acquire({ signal: opts.signal, maxWaitMs: opts.maxWaitMs, exclude: tried });
    } catch (err) {
      throw lastError && err instanceof KeyPoolExhaustedError && err.status !== 429 ? lastError : err;
    }
    tried.add(lease.slot);
    try {
      const result = await fn(lease.key, lease.slot);
      lease.release();
      return result;
    } catch (err) {
      lease.release({ error: err });
      lastError = err;
      if (!isRotatableFailure(err)) throw err;
      opts.onRotate?.({ slot: lease.slot, error: err });
    }
  }
  throw lastError ?? new KeyPoolExhaustedError(`No usable ${pool.id} key.`, 401);
}

/* ------------------------------------------------------------------ registry */

const REGISTRY_KEY = Symbol.for('codoptic.keyPools');
type Registry = Map<string, KeyPool>;
function registry(): Registry {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  if (!g[REGISTRY_KEY]) g[REGISTRY_KEY] = new Map();
  return g[REGISTRY_KEY]!;
}

const DEFAULT_CONCURRENCY: Partial<Record<PoolId, string>> = {
  freerouter: 'FREE_ROUTER_MAX_CONCURRENCY_PER_KEY',
  nvidia: 'NVIDIA_NIM_MAX_CONCURRENCY_PER_KEY',
};

/**
 * Get the process-wide pool for a provider. An explicit key (typed in the UI) goes
 * first; env keys follow. The pool survives Next.js dev reloads via globalThis.
 */
export function getKeyPool(
  id: PoolId,
  opts: { explicitKey?: string; extraEnv?: Record<string, string | undefined> } = {},
): KeyPool {
  const env = { ...codopticEnv(), ...(opts.extraEnv ?? {}) };
  const keys = collectPoolKeys(POOL_PREFIXES[id], env);
  const explicit = opts.explicitKey?.trim();
  const ordered = explicit ? [explicit, ...keys.filter((k) => k !== explicit)] : keys;
  const name = explicit && !keys.includes(explicit) ? `${id}:custom:${explicit.slice(-6)}` : id;
  const concurrencyEnv = DEFAULT_CONCURRENCY[id];
  const concurrency = Number(concurrencyEnv ? env[concurrencyEnv] : undefined);
  const reg = registry();
  let pool = reg.get(name);
  if (!pool) {
    pool = new KeyPool(name, ordered, {
      maxConcurrencyPerKey: Number.isFinite(concurrency) && concurrency > 0 ? concurrency : id === 'freerouter' ? 2 : 4,
    });
    reg.set(name, pool);
  } else if (pool.keys().join('\n') !== ordered.join('\n')) {
    pool.reconcile(ordered);
  }
  return pool;
}

/** First configured key for a provider (for "is anything configured?" checks). */
export function firstPoolKey(id: PoolId, explicitKey?: string): string {
  return explicitKey?.trim() || collectPoolKeys(POOL_PREFIXES[id], codopticEnv())[0] || '';
}

/** Test hook. */
export function resetKeyPools(): void {
  registry().clear();
}

/* ------------------------------------------------------------------ helpers */

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: unknown; message?: unknown } | undefined;
  if (typeof e?.status === 'number') return e.status;
  if (typeof e?.message === 'string') {
    const match = e.message.match(/^(\d{3})\b/);
    if (match) return Number(match[1]);
  }
  return undefined;
}

function retryAfterOf(err: unknown): number | undefined {
  const e = err as { retryAfterMs?: unknown } | undefined;
  return typeof e?.retryAfterMs === 'number' ? e.retryAfterMs : undefined;
}

function errorMessage(err: unknown): string | undefined {
  if (!err) return undefined;
  return err instanceof Error ? err.message : String(err);
}

export function isAbort(err: unknown): boolean {
  return (err as { name?: string } | undefined)?.name === 'AbortError';
}

function abortError(): Error {
  return new DOMException('Aborted', 'AbortError');
}
