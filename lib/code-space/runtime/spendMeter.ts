export interface SpendSnapshot {
  inputTokens: number;
  outputTokens: number;
  usd: number;
  calls: number;
}

export interface SpendLimits {
  maxUsd?: number;
  maxTokens?: number;
}

export interface ProviderUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

const DEFAULT_INPUT_USD_PER_M = 3;
const DEFAULT_OUTPUT_USD_PER_M = 15;

export class SpendMeter {
  private inputTokens = 0;
  private outputTokens = 0;
  private calls = 0;

  constructor(
    private readonly limits: SpendLimits = {},
    private readonly rates = { inputUsdPerM: DEFAULT_INPUT_USD_PER_M, outputUsdPerM: DEFAULT_OUTPUT_USD_PER_M },
  ) {}

  record(usage: ProviderUsage = {}, fallbackInput = 0, fallbackOutput = 0): SpendSnapshot {
    const input = usage.promptTokens ?? fallbackInput;
    const output = usage.completionTokens ?? (usage.totalTokens != null ? Math.max(0, usage.totalTokens - input) : fallbackOutput);
    this.inputTokens += Math.max(0, input);
    this.outputTokens += Math.max(0, output);
    this.calls += 1;
    return this.snapshot();
  }

  snapshot(): SpendSnapshot {
    return {
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      usd: this.usd(),
      calls: this.calls,
    };
  }

  usd(): number {
    return (this.inputTokens / 1_000_000) * this.rates.inputUsdPerM + (this.outputTokens / 1_000_000) * this.rates.outputUsdPerM;
  }

  tokens(): number {
    return this.inputTokens + this.outputTokens;
  }

  warnSoft(): boolean {
    return this.ratio() >= 0.7 && !this.exhausted();
  }

  exhausted(): boolean {
    if (this.limits.maxUsd != null && this.usd() >= this.limits.maxUsd) return true;
    if (this.limits.maxTokens != null && this.tokens() >= this.limits.maxTokens) return true;
    return false;
  }

  ratio(): number {
    const usdRatio = this.limits.maxUsd ? this.usd() / this.limits.maxUsd : 0;
    const tokenRatio = this.limits.maxTokens ? this.tokens() / this.limits.maxTokens : 0;
    return Math.max(usdRatio, tokenRatio);
  }
}

export function parseProviderUsage(payload: unknown): ProviderUsage {
  if (!payload || typeof payload !== 'object') return {};
  const record = payload as Record<string, unknown>;
  const usage = (record.usage ?? record.token_usage ?? record) as Record<string, unknown>;
  return {
    promptTokens: numberish(usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokens),
    completionTokens: numberish(usage.completion_tokens ?? usage.output_tokens ?? usage.completionTokens),
    totalTokens: numberish(usage.total_tokens ?? usage.totalTokens),
  };
}

function numberish(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const METERED_RUN_TOKEN_GUARD = 6_000_000;

/** Providers billed outside Codoptic (the user's own gateway credit or self-hosted models). */
const UNMETERED_PROVIDERS = new Set(['freerouter', 'nvidia', 'local']);

function envNumber(env: Record<string, string | undefined>, name: string): number | undefined {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** True when a token on this provider costs nothing: one billed outside Codoptic, with no price set for it. */
export function isFreeOfCharge(providerId: string, env: Record<string, string | undefined> = process.env): boolean {
  return UNMETERED_PROVIDERS.has(providerId) && !envNumber(env, 'CODE_SPACE_INPUT_USD_PER_M') && !envNumber(env, 'CODE_SPACE_OUTPUT_USD_PER_M');
}

/**
 * Spend meter for one Code run. The token cap is a runaway guard, not a budget: every turn resends
 * the thread, so a cap near the context size (the old 200k) stopped ordinary tasks after ~15 turns.
 * Rates come from CODE_SPACE_INPUT_USD_PER_M / CODE_SPACE_OUTPUT_USD_PER_M when set; gateway and
 * self-hosted providers are otherwise unmetered, and paid providers keep a conservative estimate.
 *
 * A model that costs nothing per token has no token cap, so an unattended run can go for days; its turns, time and the
 * repeat guard still bound it. The old 6M ended a free FreeRouter run after about 30 such turns and starved its reviewers,
 * which share the meter (re-bench sys3: 'Spend limit reached' at 691 s, review and test writer never ran).
 */
export function createRunSpendMeter(providerId: string, env: Record<string, string | undefined> = process.env): SpendMeter {
  const unmetered = UNMETERED_PROVIDERS.has(providerId);
  const free = isFreeOfCharge(providerId, env);
  const rates = {
    inputUsdPerM: envNumber(env, 'CODE_SPACE_INPUT_USD_PER_M') ?? (unmetered ? 0 : DEFAULT_INPUT_USD_PER_M),
    outputUsdPerM: envNumber(env, 'CODE_SPACE_OUTPUT_USD_PER_M') ?? (unmetered ? 0 : DEFAULT_OUTPUT_USD_PER_M),
  };
  return new SpendMeter(
    {
      maxUsd: envNumber(env, 'CODE_SPACE_MAX_RUN_USD') ?? 8,
      maxTokens: envNumber(env, 'CODE_SPACE_MAX_RUN_TOKENS') ?? (free ? undefined : METERED_RUN_TOKEN_GUARD),
    },
    rates,
  );
}
