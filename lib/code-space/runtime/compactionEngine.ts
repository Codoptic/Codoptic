import type { ChatMessage } from '@/lib/agent/providers';

export interface CompactResult {
  messages: ChatMessage[];
  layer: 'wipe' | 'summary' | 'none';
  flushed: boolean;
}

export function wipeOldToolResults(messages: ChatMessage[], keepRecent = 4): ChatMessage[] {
  let toolTurns = 0;
  const next = messages.map((message) => ({ ...message, toolResults: message.toolResults?.map((result) => ({ ...result })) }));
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const message = next[index];
    if (!message || message.role !== 'tool' || !message.toolResults) continue;
    toolTurns += 1;
    if (toolTurns <= keepRecent) continue;
    for (const result of message.toolResults) {
      if (result.isError) continue;
      if (result.content.length <= 160) continue;
      result.content = `${result.content.slice(0, 120)}\n[prior tool result wiped; re-fetch via read_artifact/read_file]`;
    }
  }
  return next;
}

export function structuredCompactSummary(input: {
  task: string;
  decisions?: string[];
  files?: string[];
  failingCommands?: string[];
  blockers?: string[];
}): string {
  return [
    'Compacted working state (constitution reloads after this):',
    `Task: ${input.task}`,
    input.decisions?.length ? `Decisions: ${input.decisions.join('; ')}` : 'Decisions: none recorded.',
    input.files?.length ? `Files: ${input.files.join(', ')}` : 'Files: none.',
    input.failingCommands?.length ? `Failing commands: ${input.failingCommands.join('; ')}` : 'Failing commands: none.',
    input.blockers?.length ? `Blockers: ${input.blockers.join('; ')}` : 'Blockers: none.',
  ].join('\n');
}

/** Longest slice of the seed brief that survives a summary compaction. */
const SEED_BRIEF_CHARS = 8_000;

/**
 * Compact a thread. Root Cause vs Logic (H13): the kept tail was `slice(-6)`, which could begin
 * with a tool message whose assistant tool_calls had been cut; OpenAI and Anthropic reject that
 * history with a 400. The cut now moves back to the owning assistant turn, and the original task
 * brief is kept (clipped) so the model does not lose the request it is working on.
 */
export function applyLayeredCompact(messages: ChatMessage[], summary?: string, opaque?: string, opts: { keepTail?: number } = {}): CompactResult {
  if (messages.length < 8) return { messages, layer: 'none', flushed: false };
  const wiped = wipeOldToolResults(messages);
  if (!summary && !opaque) return { messages: wiped, layer: 'wipe', flushed: true };
  let start = Math.max(1, wiped.length - (opts.keepTail ?? 6));
  while (start > 1 && wiped[start]?.role === 'tool') start -= 1;
  const kept = wiped.slice(start);
  const seedIndex = wiped.findIndex((message, index) => index > 0 && index < start && message.role === 'user');
  const seed = seedIndex > 0 ? wiped[seedIndex] : undefined;
  const seedBrief = seed
    ? {
        role: 'user' as const,
        content:
          seed.content.length > SEED_BRIEF_CHARS
            ? `${seed.content.slice(0, SEED_BRIEF_CHARS)}\n[original brief clipped at compaction; re-read files on demand]`
            : seed.content,
      }
    : undefined;
  return {
    layer: 'summary',
    flushed: true,
    messages: [
      wiped[0],
      seedBrief,
      opaque ? { role: 'user' as const, content: `Opaque compact: ${opaque}` } : undefined,
      summary ? { role: 'user' as const, content: summary } : undefined,
      ...kept.filter((message) => message.role !== 'system'),
    ].filter((message): message is ChatMessage => Boolean(message)),
  };
}

/** Rough token estimate for a thread (4 chars per token, tool payloads included). */
export function estimateThreadTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const message of messages) {
    chars += message.content.length;
    for (const result of message.toolResults ?? []) chars += result.content.length;
    for (const call of message.toolCalls ?? []) chars += call.name.length + JSON.stringify(call.input ?? {}).length;
  }
  return Math.ceil(chars / 4);
}

/** Token level that triggers a summary compaction; old tool output is wiped from 60% of it. */
export function compactThresholdTokens(env: Record<string, string | undefined> = process.env): number {
  const raw = Number(env.CODE_SPACE_COMPACT_TOKENS);
  return Number.isFinite(raw) && raw >= 8_000 ? raw : 100_000;
}
