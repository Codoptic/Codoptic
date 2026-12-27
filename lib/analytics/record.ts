import type { AgentId } from '@/lib/agents/outside/types';
import { recordUsage } from './ledger';
import { scheduleBudgetCheck, usdFor } from './budgets';
import { usageScope } from './scope';
import type { UsageKind } from './types';

/** Who a use belongs to. Only counts and names go into the record: never a message, a file name or code. */
export interface UsageContext {
  kind?: UsageKind;
  agent?: AgentId;
  project?: string;
  runId?: string;
  sessionId?: string;
}

export interface ModelReply {
  provider: string;
  model: string;
  context?: UsageContext;
  /** What the provider reported. Missing figures are counted from the text, and marked as estimated. */
  usage?: { promptTokens?: number; completionTokens?: number; cachedTokens?: number };
  /** Counted from the text when the provider gave no figures. */
  estimatedInput: number;
  estimatedOutput: number;
  tools?: string[];
  ms?: number;
}

/** Characters divided by four: the same rough count the run's spend meter uses when a provider gives none. */
export const tokensFromChars = (chars: number): number => Math.ceil(Math.max(0, chars) / 4);

/**
 * Records one model reply. A failure here is logged and dropped: the run that made the reply goes on regardless.
 */
export function recordModelReply(reply: ModelReply): void {
  try {
    const provided = reply.usage?.promptTokens !== undefined && reply.usage?.completionTokens !== undefined;
    const inputTokens = reply.usage?.promptTokens ?? reply.estimatedInput;
    const outputTokens = reply.usage?.completionTokens ?? reply.estimatedOutput;
    const context: UsageContext = { ...usageScope.getStore(), ...reply.context };
    recordUsage({
      at: Date.now(),
      kind: context.kind ?? 'other',
      agent: context.agent ?? 'codoptic',
      provider: reply.provider,
      model: reply.model,
      project: context.project,
      runId: context.runId,
      sessionId: context.sessionId,
      inputTokens,
      outputTokens,
      cachedTokens: reply.usage?.cachedTokens,
      usd: usdFor(reply.provider, reply.model, inputTokens, outputTokens),
      ms: reply.ms,
      tools: reply.tools,
      estimated: !provided,
    });
    scheduleBudgetCheck();
  } catch (error) {
    console.error('[usage] a reply was not recorded', error instanceof Error ? error.message : 'failed');
  }
}

/**
 * Records a use of a service (search, research, a picture, a voice note). Figures come from the service's own usage when it sent
 * any; otherwise the use is counted as one reply with no tokens, marked as estimated.
 */
export function recordServiceUse(args: { kind: UsageKind; provider: string; model: string; usage?: Record<string, unknown>; context?: UsageContext; ms?: number }): void {
  const number = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const value = args.usage?.[key];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
    return undefined;
  };
  const input = number('input_tokens', 'prompt_tokens');
  const output = number('output_tokens', 'completion_tokens');
  recordModelReply({
    provider: args.provider,
    model: args.model || 'unknown',
    context: { ...args.context, kind: args.kind },
    usage: input === undefined && output === undefined ? undefined : { promptTokens: input ?? 0, completionTokens: output ?? 0 },
    estimatedInput: 0,
    estimatedOutput: 0,
    ms: args.ms,
  });
}
