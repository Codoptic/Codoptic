/**
 * Numbered API-key pools with rotation, health tracking, and per-key concurrency.
 *
 * Keys come from `<PREFIX>`, `<PREFIX>_1` … `<PREFIX>_32` (the FreeRouter `.env` layout).
 * Each call starts at the next healthy slot (round robin), so load spreads across keys.
 *
 * Slot health rules (mirroring FreeRouter's own gateway failover):
 * - 401            → slot invalid for 30 minutes, doubling each time the key is rejected again (capped at a
 *                    day). The rejection is kept on disk by a hash of the key, so a new process (a server
 *                    restart, the headless CLI, a bench run) skips a revoked key instead of trying it first.
 * - 403            → slot benched for 10 minutes (scope or model not allowed on that key).
 * - 429            → slot benched for Retry-After (default 15 s, capped at 5 minutes).
 * - 5xx / network  → slot benched for 10 seconds.
 * - 404 with a model → that key cannot call that model now (NIM: "Function ... Not found for account", either
 *                    an account without the model or the model's deployment being down). The pair (key, model)
 *                    is skipped for 5 minutes and the next key is tried; the key stays healthy for other models.
 *                    When every key refused the model it is reported unavailable (status 404), so the caller
 *                    moves down its model ladder.
 * - 400/413/422    → caller error; returned at once, other keys would fail the same way.
 *
 * Gateways such as FreeRouter reject bursts per key ("Too many concurrent or recent
 * requests for this key"), so every slot also has an in-flight cap; extra callers wait
 * for a free slot instead of failing.
 */
import { createHash } from 'node:crypto';
import { promises as fsp, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnvFile } from './envFile';
import { savedProviderEntries } from './savedKeyStore';
import type { RetryError } from './retry';
import { isBudgetSpent } from './requestBudget';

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
  fish: ['FISH_AUDIO_API_KEY'],
  exa: ['EXA_API_KEY'],
  tavily: ['TAVILY_API_KEY'],
  brave: ['BRAVE_SEARCH_API_KEY'],
  firecrawl: ['FIRECRAWL_API_KEY'],
} as const satisfies Record<string, readonly string[]>;

export type PoolId = keyof typeof POOL_PREFIXES;

const MAX_SLOT_INDEX = 32;
const INVALID_MS = 30 * 60_000;
/**
 * How long a key is skipped for a model it answered 404 for. Short on purpose: NIM also answers 404 "Function not
 * found" while a model's deployment is down (measured 22 Dec 2026: Ultra 404 on every key in the morning, 200 on
 * every key an hour later), so a long block would outlast the outage.
 */
export const MODEL_BLOCK_MS = 5 * 60_000;
const INVALID_CAP_MS = 24 * 60 * 60_000;
/** A stored rejection is forgotten this long after its wait ended without the key being rejected again. */
const HEALTH_RETENTION_MS = 7 * 24 * 60 * 60_000;
const FORBIDDEN_MS = 10 * 60_000;
const RATE_LIMIT_DEFAULT_MS = 15_000;
/**
 * NVIDIA answers 429 with no time to wait when one model is full, on some keys and not on others at the same moment, while its
 * other models answer on every key (27 Dec 2026: Super refused on two keys of six, Lightning on none of 43 calls). So only that
 * model rests on that key, and briefly. Resting the whole key for 15 s emptied the pool for everything after six such answers.
 */
const MODEL_FULL_MS = 4_000;
const RATE_LIMIT_CAP_MS = 5 * 60_000;
const TRANSIENT_MS = 10_000;

/** FreeRouter's wording when the providers behind it, not the caller's key, are out of quota. */
const UPSTREAM_LIMITED = /upstream quota is temporarily exhausted|no eligible upstream/i;

/** A gateway's answer that it cannot serve this model now, rather than a fault of the key or the service. */
export const MODEL_UNAVAILABLE = /upstream_request_rejected|upstream rejected|upstream_unavailable|no eligible upstream|model_unavailable|degraded function|model (?:is )?(?:not found|unavailable|not available)/i;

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

/** Every non-empty key for the given prefixes with the variable it came from, in slot order, de-duplicated. */
export function collectPoolKeyEntries(
  prefixes: readonly string[],
  env: Record<string, string | undefined>,
): Array<{ key: string; name: string }> {
  const seen = new Set<string>();
  const out: Array<{ key: string; name: string }> = [];
  const push = (name: string) => {
    const key = env[name]?.trim().replace(/^['"]|['"]$/g, '');
    if (!key || seen.has(key) || /^(?:your|change|replace|xxx|<)/i.test(key) || key.endsWith('-api-key')) return;
    seen.add(key);
    out.push({ key, name });
  };
  for (const prefix of prefixes) {
    push(prefix);
    for (let i = 1; i <= MAX_SLOT_INDEX; i++) push(`${prefix}_${i}`);
  }
  return out;
}

/** Collect every non-empty key for the given prefixes, in slot order, de-duplicated. */
export function collectPoolKeys(prefixes: readonly string[], env: Record<string, string | undefined>): string[] {
  return collectPoolKeyEntries(prefixes, env).map((entry) => entry.key);
}

/* ------------------------------------------------------------------ pool */

interface Slot {
  key: string;
  index: number;
  /** The variable the key came from, for messages; never the key itself. */
  name?: string;
  /** Times in a row the key was rejected as invalid (401). Sets how long it is skipped. */
  strikes: number;
  invalidUntil: number;
  benchedUntil: number;
  inFlight: number;
  lastError?: string;
  /** Models this key's account cannot call (404), with when to try again. */
  modelBlocks: Map<string, number>;
  /** Models that were full on this key a moment ago, with when to ask again. */
  modelFull: Map<string, number>;
}

export interface KeyLease {
  key: string;
  slot: number;
  /** The variable the key came from (for example FREE_ROUTER_API_KEY_1), when known. */
  name?: string;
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
  name?: string;
  fingerprint: string;
  state: 'healthy' | 'busy' | 'benched' | 'invalid';
  inFlight: number;
  retryInMs: number;
  lastError?: string;
}

export class KeyPoolExhaustedError extends Error implements RetryError {
  status: number;
  retryAfterMs?: number;
  code: string = 'key_pool_exhausted';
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

  constructor(id: string, keys: string[], opts: { maxConcurrencyPerKey?: number; names?: readonly (string | undefined)[] } = {}) {
    this.id = id;
    this.maxConcurrencyPerKey = Math.max(1, opts.maxConcurrencyPerKey ?? 4);
    this.slots = keys.map((key, index) => makeSlot(key, index + 1, opts.names?.[index]));
  }

  get size(): number {
    return this.slots.length;
  }

  keys(): string[] {
    return this.slots.map((s) => s.key);
  }

  /** Names of the variables the keys came from, in slot order. */
  names(): (string | undefined)[] {
    return this.slots.map((s) => s.name);
  }

  /** Replace the key list while keeping health for keys that stay. */
  reconcile(keys: string[], names?: readonly (string | undefined)[]): void {
    const byKey = new Map(this.slots.map((s) => [s.key, s]));
    this.slots = keys.map((key, index) => {
      const existing = byKey.get(key);
      // Keep the same object: in-flight leases hold it, and a copy would leave inFlight stuck above zero.
      if (existing) {
        existing.index = index + 1;
        existing.name = names?.[index] ?? existing.name;
        return existing;
      }
      return makeSlot(key, index + 1, names?.[index]);
    });
    this.cursor = this.cursor % Math.max(1, this.slots.length);
    this.wake();
  }

  snapshot(now = Date.now()): PoolSlotSnapshot[] {
    return this.slots.map((s) => ({
      slot: s.index,
      name: s.name,
      fingerprint: `${s.key.slice(0, 6)}…${s.key.slice(-2)}`,
      state: s.invalidUntil > now ? 'invalid' : s.benchedUntil > now ? 'benched' : s.inFlight >= this.maxConcurrencyPerKey ? 'busy' : 'healthy',
      inFlight: s.inFlight,
      retryInMs: Math.max(0, Math.max(s.invalidUntil, s.benchedUntil) - now),
      lastError: s.lastError,
    }));
  }

  /**
   * Wait for a usable slot. Throws KeyPoolExhaustedError when no key is configured or
   * every key is invalid (status 401), or when `maxWaitMs` passes (status 429). With no `maxWaitMs`, a caller
   * waits as long as some key is only busy with other calls, so a large swarm queues for the keys instead of failing;
   * it gives up after two minutes only while every key is rate limited.
   */
  /** Milliseconds until a key that is not invalid is ready again for this model: 0 when one is ready now. */
  soonestReadyMs(model?: string): number {
    const now = Date.now();
    const live = this.slots.filter((s) => s.invalidUntil <= now);
    if (!live.length) return 0;
    return Math.min(...live.map((s) => Math.max(0, restsUntil(s, model?.trim() || undefined) - now)));
  }

  async acquire(opts: { signal?: AbortSignal; maxWaitMs?: number; exclude?: Set<number>; model?: string } = {}): Promise<KeyLease> {
    if (!this.slots.length) throw new KeyPoolExhaustedError(`No API keys configured for ${this.id}.`, 401);
    const deadline = Date.now() + (opts.maxWaitMs ?? 120_000);
    const model = opts.model?.trim() || undefined;
    for (;;) {
      if (opts.signal?.aborted) throw abortError();
      const now = Date.now();
      const usable = this.slots.filter((s) => s.invalidUntil <= now && !opts.exclude?.has(s.index) && !blockedFor(s, model, now));
      if (!usable.length && model && this.slots.some((s) => s.invalidUntil <= now && !opts.exclude?.has(s.index))) {
        const err = new KeyPoolExhaustedError(
          `No ${this.id} key can call ${model}: every key's account answered 404 for it. Use another model.`,
          404,
        );
        err.code = 'model_not_entitled';
        (err as KeyPoolExhaustedError & { model?: string }).model = model;
        throw err;
      }
      if (!usable.length) {
        const any = this.slots.some((s) => s.invalidUntil <= now);
        const detail = this.slots.map((s) => `${slotLabel(s)}: ${s.lastError ?? 'invalid'}`).join('; ');
        throw new KeyPoolExhaustedError(
          any ? `Every remaining ${this.id} key was already tried for this request (${detail}).` : `Every ${this.id} key is invalid (${detail}).`,
          any ? 503 : 401,
        );
      }
      for (let i = 0; i < this.slots.length; i++) {
        const slot = this.slots[(this.cursor + i) % this.slots.length]!;
        if (slot.invalidUntil > now || restsUntil(slot, model) > now || opts.exclude?.has(slot.index)) continue;
        if (blockedFor(slot, model, now)) continue;
        if (slot.inFlight >= this.maxConcurrencyPerKey) continue;
        this.cursor = (this.cursor + i + 1) % this.slots.length;
        slot.inFlight++;
        return this.lease(slot, model);
      }
      const nextFree = Math.min(...usable.map((s) => (restsUntil(s, model) > now ? restsUntil(s, model) - now : Number.POSITIVE_INFINITY)));
      const remaining = deadline - now;
      const onlyBusy = opts.maxWaitMs === undefined && usable.some((s) => restsUntil(s, model) <= now);
      if (remaining <= 0 && !onlyBusy) {
        throw new KeyPoolExhaustedError(
          `All ${this.id} keys are busy or rate limited.`,
          429,
          Number.isFinite(nextFree) ? nextFree : 2_000,
        );
      }
      await this.waitForChange(Math.min(onlyBusy ? 5_000 : remaining, Number.isFinite(nextFree) ? nextFree + 5 : 5_000, 5_000), opts.signal);
    }
  }

  /** Rate limits in a row on a gateway model, cleared when it answers (see the provider's rung backoff). */
  private readonly modelLimitStreak = new Map<string, number>();

  /** Counts one more rate limit in a row on `model` and returns the count. */
  noteModelRateLimit(model: string): number {
    const streak = (this.modelLimitStreak.get(model) ?? 0) + 1;
    this.modelLimitStreak.set(model, streak);
    return streak;
  }

  clearModelRateLimit(model: string): void {
    this.modelLimitStreak.delete(model);
  }

  /** Models that refused a provider's thinking switch: they are not sent it again. */
  private readonly thinkingSwitchRefusedBy = new Set<string>();

  noteThinkingSwitchRefused(model: string): void {
    this.thinkingSwitchRefusedBy.add(model);
  }

  refusedThinkingSwitch(model: string): boolean {
    return this.thinkingSwitchRefusedBy.has(model);
  }

  /** Skip `model` on every key for `ms`: the model is unavailable behind a shared gateway account, whichever key asks. */
  blockModel(model: string, ms = MODEL_BLOCK_MS): void {
    const until = Date.now() + ms;
    for (const slot of this.slots) slot.modelBlocks.set(model, until);
  }

  /** Which keys can call `model`, as far as the pool has learned (a never-tried pair counts as able). */
  entitledSlots(model: string, now = Date.now()): number[] {
    return this.slots.filter((s) => !blockedFor(s, model, now)).map((s) => s.index);
  }

  private lease(slot: Slot, model?: string): KeyLease {
    let released = false;
    return {
      key: slot.key,
      slot: slot.index,
      name: slot.name,
      release: (outcome = {}) => {
        if (released) return;
        released = true;
        slot.inFlight = Math.max(0, slot.inFlight - 1);
        this.record(slot, outcome, model);
        this.wake();
      },
    };
  }

  private record(slot: Slot, outcome: LeaseOutcome, model?: string): void {
    const now = Date.now();
    const status = outcome.status ?? statusOf(outcome.error);
    if (status === undefined && !outcome.error) {
      slot.lastError = undefined;
      if (model && slot.modelBlocks.delete(model)) rememberSlot(slot, now);
      // The key works: a stored rejection (a revoked key that was restored upstream) no longer applies.
      if (slot.strikes > 0) {
        slot.strikes = 0;
        slot.invalidUntil = 0;
        rememberSlot(slot, now);
      }
      return;
    }
    const message = errorMessage(outcome.error) ?? (status ? `HTTP ${status}` : 'error');
    slot.lastError = message.slice(0, 160);
    if (model && (status === 404 || (status !== 401 && status !== 403 && MODEL_UNAVAILABLE.test(message)))) {
      // This account cannot call this model, or the gateway has no upstream for it now; the key is fine for the
      // others. Benching the key instead made the rescue to another model on the same gateway wait 10 s for it.
      // A rung the provider already passed over (blockModel) keeps the time it was given.
      if ((outcome.error as { rungFailed?: boolean } | undefined)?.rungFailed) return;
      // A provider can give a longer time for a model it knows its gateway does not have (openaiCompatibleProvider).
      slot.modelBlocks.set(model, now + ((outcome.error as { modelBlockMs?: number } | undefined)?.modelBlockMs ?? MODEL_BLOCK_MS));
      rememberSlot(slot, now);
      return;
    }
    if (status === 401) {
      // Another call already marked it while this one was in flight: one rejection, not two.
      if (slot.invalidUntil > now) return;
      slot.strikes += 1;
      const wait = Math.min(INVALID_MS * 2 ** (slot.strikes - 1), INVALID_CAP_MS);
      slot.invalidUntil = now + wait;
      rememberSlot(slot, now);
      console.warn(
        `[codoptic] ${slotLabel(slot)} (${this.id}) was rejected as invalid (${slot.lastError}); skipping it for ${formatWait(wait)}. Replace or remove it to stop this.`,
      );
    } else if (status === 403) {
      slot.benchedUntil = now + FORBIDDEN_MS;
    } else if (status === 429 && this.id === 'nvidia' && model && !(outcome.retryAfterMs ?? retryAfterOf(outcome.error))) {
      slot.modelFull.set(model, now + MODEL_FULL_MS);
    } else if (status === 429) {
      // A gateway whose upstreams are out of quota is not limiting this key: a long bench would also block the models
      // that still answer on it.
      const wait = UPSTREAM_LIMITED.test(message) ? TRANSIENT_MS : outcome.retryAfterMs ?? retryAfterOf(outcome.error) ?? RATE_LIMIT_DEFAULT_MS;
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

function makeSlot(key: string, index: number, name?: string): Slot {
  const stored = recalledKeyHealth(key);
  const now = Date.now();
  const modelBlocks = new Map<string, number>();
  for (const [model, until] of Object.entries(stored?.models ?? {})) if (typeof until === 'number' && until > now) modelBlocks.set(model, until);
  return {
    modelBlocks,
    modelFull: new Map(),
    key,
    index,
    name,
    strikes: stored?.strikes ?? 0,
    invalidUntil: stored?.invalidUntil ?? 0,
    benchedUntil: 0,
    inFlight: 0,
    lastError: stored?.lastError,
  };
}

function restsUntil(slot: Slot, model: string | undefined): number {
  return Math.max(slot.benchedUntil, (model && slot.modelFull.get(model)) || 0);
}

function blockedFor(slot: Slot, model: string | undefined, now: number): boolean {
  if (!model) return false;
  const until = slot.modelBlocks.get(model);
  return until !== undefined && until > now;
}

/** Store what the pool learned about a key (rejection, model entitlement), or drop the record when nothing is left. */
function rememberSlot(slot: Slot, now: number): void {
  const models: Record<string, number> = {};
  for (const [model, until] of slot.modelBlocks) if (until > now) models[model] = until;
  if (slot.strikes === 0 && slot.invalidUntil <= now && !Object.keys(models).length) {
    forgetKeyHealth(slot.key);
    return;
  }
  rememberKeyHealth(slot.key, {
    invalidUntil: slot.invalidUntil,
    strikes: slot.strikes,
    lastError: slot.lastError,
    at: now,
    ...(Object.keys(models).length ? { models } : {}),
  });
}

function slotLabel(slot: Slot): string {
  return slot.name ?? `#${slot.index}`;
}

function formatWait(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes >= 60 ? `${Math.round(minutes / 60)} h` : `${minutes} min`;
}

/* ------------------------------------------------------------------ stored key health */

interface KeyHealthRecord {
  invalidUntil: number;
  strikes: number;
  lastError?: string;
  /** When the key was last rejected. */
  at: number;
  /** Models the key's account cannot call, with when to try again. */
  models?: Record<string, number>;
}

/** A short hash of the key: the file never holds the key, and a new value in the same variable starts clean. */
export function keyFingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 24);
}

/**
 * Where rejections are kept: CODOPTIC_KEY_HEALTH_FILE, else key-health.json in the Codoptic state folder. Tests keep
 * nothing unless they name a file, because the shared test setup gives every test file one state folder and a key one
 * test rejected would be skipped in the next.
 */
function keyHealthFile(): string | null {
  const explicit = process.env.CODOPTIC_KEY_HEALTH_FILE?.trim();
  if (explicit) return explicit;
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return null;
  const base = process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
  return path.join(base, 'key-health.json');
}

const HEALTH_CACHE_KEY = Symbol.for('codoptic.keyHealth');

function keyHealth(): Map<string, KeyHealthRecord> | null {
  const file = keyHealthFile();
  if (!file) return null;
  const g = globalThis as unknown as Record<symbol, { file: string; records: Map<string, KeyHealthRecord> } | undefined>;
  const cached = g[HEALTH_CACHE_KEY];
  if (cached && cached.file === file) return cached.records;
  const records = new Map<string, KeyHealthRecord>();
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, KeyHealthRecord>;
    const now = Date.now();
    for (const [fingerprint, record] of Object.entries(parsed)) {
      if (typeof record?.invalidUntil !== 'number' || typeof record.strikes !== 'number') continue;
      const modelBlockLive = Object.values(record.models ?? {}).some((until) => typeof until === 'number' && until > now);
      if (record.invalidUntil + HEALTH_RETENTION_MS < now && !modelBlockLive) continue;
      records.set(fingerprint, record);
    }
  } catch {
    /* no file yet, or unreadable: start clean */
  }
  g[HEALTH_CACHE_KEY] = { file, records };
  return records;
}

function recalledKeyHealth(key: string): KeyHealthRecord | undefined {
  return keyHealth()?.get(keyFingerprint(key));
}

function writeKeyHealth(records: Map<string, KeyHealthRecord>): void {
  const file = keyHealthFile();
  if (!file) return;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(Object.fromEntries(records), null, 2), { mode: 0o600 });
    renameSync(temp, file);
  } catch {
    /* a read-only home folder only loses the memory across restarts */
  }
}

function rememberKeyHealth(key: string, record: KeyHealthRecord): void {
  const records = keyHealth();
  if (!records) return;
  records.set(keyFingerprint(key), record);
  writeKeyHealth(records);
}

function forgetKeyHealth(key: string): void {
  const records = keyHealth();
  if (!records?.delete(keyFingerprint(key))) return;
  writeKeyHealth(records);
}

/* ------------------------------------------------------------------ rotation helper */

/**
 * True when another key could plausibly succeed where this one failed. With a model, a 404 counts too: hosted
 * model APIs entitle models per account, so the next key may be able to call a model this one cannot.
 */
export function isRotatableFailure(err: unknown, opts: { model?: string } = {}): boolean {
  if (isAbort(err) || isBudgetSpent(err)) return false;
  if ((err as { code?: string } | undefined)?.code === 'model_not_entitled') return false;
  const status = statusOf(err);
  if (status === undefined) return true; // network / timeout
  if (status === 404 && opts.model) return true;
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
  opts: { signal?: AbortSignal; maxWaitMs?: number; model?: string; maxKeys?: number; onRotate?: (info: { slot: number; error: unknown }) => void } = {},
): Promise<T> {
  const tried = new Set<number>();
  let lastError: unknown;
  let keysLeft = opts.maxKeys ?? pool.size;
  while (tried.size < pool.size && keysLeft > 0) {
    let lease: KeyLease;
    try {
      lease = await pool.acquire({ signal: opts.signal, maxWaitMs: opts.maxWaitMs, exclude: tried, model: opts.model });
    } catch (err) {
      throw lastError && err instanceof KeyPoolExhaustedError && err.status !== 429 ? lastError : err;
    }
    tried.add(lease.slot);
    keysLeft -= 1;
    try {
      const result = await fn(lease.key, lease.slot);
      lease.release();
      return result;
    } catch (err) {
      // Running out of the call's requests says nothing about this key, so it is not benched for it.
      lease.release(isBudgetSpent(err) ? undefined : { error: err });
      lastError = err;
      if (!isRotatableFailure(err, { model: opts.model })) throw err;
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
  opts: { explicitKey?: string; extraEnv?: Record<string, string | undefined>; extraEntries?: Array<{ key: string; name: string }> } = {},
): KeyPool {
  const env = { ...codopticEnv(), ...(opts.extraEnv ?? {}) };
  const entries = collectPoolKeyEntries(POOL_PREFIXES[id], env);
  // Keys saved in Settings come after the environment keys, de-duplicated by value.
  const known = new Set(entries.map((entry) => entry.key));
  // A model provider's key saved from Settings joins the pool after the environment's keys.
  for (const extra of [...(opts.extraEntries ?? []), ...savedProviderEntries(id)]) {
    if (!known.has(extra.key)) entries.push(extra);
    known.add(extra.key);
  }
  const keys = entries.map((entry) => entry.key);
  const explicit = opts.explicitKey?.trim();
  const orderedEntries = explicit
    ? [{ key: explicit, name: entries.find((e) => e.key === explicit)?.name ?? 'the key entered in settings' }, ...entries.filter((e) => e.key !== explicit)]
    : entries;
  const ordered = orderedEntries.map((entry) => entry.key);
  const names = orderedEntries.map((entry) => entry.name);
  const name = explicit && !keys.includes(explicit) ? `${id}:custom:${explicit.slice(-6)}` : id;
  const concurrencyEnv = DEFAULT_CONCURRENCY[id];
  const concurrency = Number(concurrencyEnv ? env[concurrencyEnv] : undefined);
  const reg = registry();
  let pool = reg.get(name);
  if (!pool) {
    pool = new KeyPool(name, ordered, {
      maxConcurrencyPerKey: Number.isFinite(concurrency) && concurrency > 0 ? concurrency : id === 'freerouter' ? 2 : 4,
      names,
    });
    reg.set(name, pool);
  } else if (pool.keys().join('\n') !== ordered.join('\n') || pool.names().join('\n') !== names.join('\n')) {
    pool.reconcile(ordered, names);
  }
  return pool;
}

/** First configured key for a provider (for "is anything configured?" checks). */
export function firstPoolKey(id: PoolId, explicitKey?: string): string {
  return explicitKey?.trim() || collectPoolKeys(POOL_PREFIXES[id], codopticEnv())[0] || '';
}

/** Test hook: forget every pool and the in-memory copy of stored key health (as a new process would). */
export function resetKeyPools(): void {
  registry().clear();
  delete (globalThis as unknown as Record<symbol, unknown>)[HEALTH_CACHE_KEY];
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

export function retryAfterOf(err: unknown): number | undefined {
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
