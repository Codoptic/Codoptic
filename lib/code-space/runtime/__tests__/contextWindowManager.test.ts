import { describe, expect, it } from 'vitest';
import {
  allocateContextBudget,
  compressMessageHistory,
  contextWindowForModel,
  estimateTokens,
  fallbackContextBudget,
  isContentFilterError,
  isContextLimitError,
  isReduciblePromptError,
  skeletonizeFileContent,
  formatEvidenceBody,
} from '../contextWindowManager';

describe('estimateTokens', () => {
  it('estimates tokens from character length', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a'.repeat(380))).toBe(100);
  });
});

describe('contextWindowForModel', () => {
  it('returns correct windows for known models', () => {
    expect(contextWindowForModel('gpt-4o')).toBe(128_000);
    expect(contextWindowForModel('gpt-4')).toBe(8_192);
    expect(contextWindowForModel('gpt-35-turbo-16k')).toBe(16_384);
    expect(contextWindowForModel('gpt-35-turbo')).toBe(4_096);
    expect(contextWindowForModel('claude-3-5-sonnet')).toBe(200_000);
  });

  it('returns a safe default for unknown models', () => {
    expect(contextWindowForModel('unknown-model')).toBe(128_000);
    expect(contextWindowForModel('')).toBe(128_000);
  });

  it('matches case-insensitively', () => {
    expect(contextWindowForModel('GPT-4O')).toBe(128_000);
    expect(contextWindowForModel('Azure-GPT-4-turbo-preview')).toBe(128_000);
  });
});

describe('allocateContextBudget', () => {
  it('returns full budget for large context models', () => {
    const budget = allocateContextBudget('gpt-4o');
    expect(budget.maxFiles).toBe(24);
    expect(budget.maxCharsPerFile).toBe(16_000);
    expect(budget.maxIndexEntries).toBe(800);
    expect(budget.useSkeleton).toBe(false);
  });

  it('reduces budget for small context models', () => {
    const budget = allocateContextBudget('gpt-4');
    expect(budget.maxFiles).toBeLessThan(24);
    expect(budget.maxCharsPerFile).toBeLessThan(16_000);
    expect(budget.useSkeleton).toBe(true);
  });

  it('enables skeleton for tiny context models', () => {
    const budget = allocateContextBudget('gpt-35-turbo');
    expect(budget.useSkeleton).toBe(true);
    expect(budget.maxFiles).toBeLessThanOrEqual(6);
  });

  it('applies conservative defaults for empty model string', () => {
    const budget = allocateContextBudget('');
    // 32K default — should still fit reasonable evidence
    expect(budget.maxFiles).toBeGreaterThan(0);
    expect(budget.maxIndexEntries).toBeGreaterThan(0);
  });
});

describe('fallbackContextBudget', () => {
  it('halves all limits and enables skeleton', () => {
    const original = { maxFiles: 16, maxCharsPerFile: 8_000, maxIndexEntries: 400, useSkeleton: false };
    const fallback = fallbackContextBudget(original);
    expect(fallback.maxFiles).toBe(8);
    expect(fallback.maxCharsPerFile).toBe(4_000);
    expect(fallback.maxIndexEntries).toBe(200);
    expect(fallback.useSkeleton).toBe(true);
  });

  it('respects minimum floor values', () => {
    const tight = { maxFiles: 4, maxCharsPerFile: 800, maxIndexEntries: 50, useSkeleton: true };
    const fallback = fallbackContextBudget(tight);
    expect(fallback.maxFiles).toBeGreaterThanOrEqual(4);
    expect(fallback.maxCharsPerFile).toBeGreaterThanOrEqual(800);
    expect(fallback.maxIndexEntries).toBeGreaterThanOrEqual(50);
  });
});

describe('skeletonizeFileContent', () => {
  it('extracts TypeScript exports and function signatures', () => {
    const content = [
      "import { foo } from './foo';",
      'export interface Config { timeout: number; }',
      'export function run(cfg: Config): void {',
      '  const x = 1;',
      '  console.log(x);',
      '}',
      'export const MAX = 100;',
    ].join('\n');

    const skeleton = skeletonizeFileContent('app.ts', content);
    expect(skeleton).toContain("import { foo } from './foo';");
    expect(skeleton).toContain('export interface Config');
    expect(skeleton).toContain('export function run(cfg: Config): void {');
    expect(skeleton).toContain('export const MAX = 100;');
    // Implementation body should be collapsed
    expect(skeleton).not.toContain('console.log(x)');
  });

  it('handles Python files', () => {
    const content = [
      'from os import path',
      'import sys',
      'class MyClass:',
      '    def __init__(self):',
      '        self.x = 1',
      'def helper(a: int) -> str:',
      '    return str(a)',
    ].join('\n');

    const skeleton = skeletonizeFileContent('util.py', content);
    expect(skeleton).toContain('from os import path');
    expect(skeleton).toContain('class MyClass:');
    expect(skeleton).toContain('def helper(a: int) -> str:');
    expect(skeleton).not.toContain('return str(a)');
  });

  it('returns truncated content for unknown extensions', () => {
    const skeleton = skeletonizeFileContent('data.csv', 'a,b,c\n'.repeat(1000));
    expect(skeleton.length).toBeLessThan(700);
    expect(skeleton).toContain('[truncated]');
  });
});

describe('error detection', () => {
  it('detects context limit errors', () => {
    expect(isContextLimitError(new Error('context length exceeded'))).toBe(true);
    expect(isContextLimitError(new Error('maximum context window reached'))).toBe(true);
    expect(isContextLimitError(Object.assign(new Error('Request Entity Too Large'), { status: 413 }))).toBe(true);
    expect(isContextLimitError(new Error('tokens exceeded maximum'))).toBe(true);
    expect(isContextLimitError(new Error('reduce the length of the input'))).toBe(true);
    expect(isContextLimitError(new Error('unrelated network error'))).toBe(false);
    expect(isContextLimitError(null)).toBe(false);
  });

  it('detects Azure content filter errors', () => {
    expect(isContentFilterError(new Error('400 Bad Request: content_filter policy violation'))).toBe(true);
    expect(isContentFilterError(new Error('The response was filtered due to content management policy'))).toBe(true);
    expect(isContentFilterError(new Error('ResponsibleAIPolicyViolation'))).toBe(true);
    expect(isContentFilterError(new Error('500 Internal Server Error'))).toBe(false);
    expect(isContentFilterError(new Error('rate limit exceeded'))).toBe(false);
  });

  it('isReduciblePromptError matches both classes', () => {
    expect(isReduciblePromptError(new Error('context length exceeded'))).toBe(true);
    expect(isReduciblePromptError(new Error('content_filter triggered'))).toBe(true);
    expect(isReduciblePromptError(new Error('ECONNRESET'))).toBe(false);
  });
});

describe('compressMessageHistory', () => {
  it('trims old tool results but keeps recent ones intact', () => {
    const longContent = 'x'.repeat(2_000);
    const messages = [
      { role: 'system', content: 'system' },
      { role: 'user', content: 'task' },
      { role: 'assistant', content: 'thinking' },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 't1', content: longContent }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 't2', content: longContent }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 't3', content: longContent }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 't4', content: longContent }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 't5', content: longContent }] }, // most recent
    ];

    compressMessageHistory(messages, 3);

    // Most recent 3 tool turns should be intact
    const toolTurns = messages.filter((m) => m.role === 'tool');
    expect(toolTurns[4]?.toolResults?.[0]?.content.length).toBe(longContent.length); // newest
    expect(toolTurns[3]?.toolResults?.[0]?.content.length).toBe(longContent.length);
    expect(toolTurns[2]?.toolResults?.[0]?.content.length).toBe(longContent.length);
    // Older turns should be truncated
    expect(toolTurns[1]?.toolResults?.[0]?.content).toContain('[prior tool result truncated for context]');
    expect(toolTurns[0]?.toolResults?.[0]?.content).toContain('[prior tool result truncated for context]');
  });

  it('does not modify non-tool messages', () => {
    const messages = [
      { role: 'system', content: 'x'.repeat(5_000) },
      { role: 'user', content: 'x'.repeat(5_000) },
    ];
    compressMessageHistory(messages, 4);
    expect(messages[0]?.content.length).toBe(5_000);
    expect(messages[1]?.content.length).toBe(5_000);
  });
});

describe('context window registry (audit C3/C5)', () => {
  it('matches the most specific family: gpt-4.1 is not gpt-4', async () => {
    const { contextWindowForModel } = await import('../contextWindowManager');
    expect(contextWindowForModel('gpt-4.1-mini', {})).toBe(1_047_576);
    expect(contextWindowForModel('gpt-4', {})).toBe(8_192);
    expect(contextWindowForModel('gpt-4o', {})).toBe(128_000);
    expect(contextWindowForModel('claude-sonnet-4-5', {})).toBe(200_000);
    expect(contextWindowForModel('groq/openai/gpt-oss-120b', {})).toBe(128_000);
  });

  it('uses catalogued windows for 2026 models and aliases, and honours an operator override', async () => {
    const { contextWindowForModel } = await import('../contextWindowManager');
    // fr-code is asked for after Ultra, so it takes Ultra's window, capped by FreeRouter's 4.5 MB request body.
    expect(contextWindowForModel('fr-code', {})).toBe(800_000);
    // With a ladder of the alias alone, its own (weakest fallback's) window.
    expect(contextWindowForModel('fr-code', { FREE_ROUTER_MODEL_LADDER: 'fr-code' })).toBe(256_000);
    expect(contextWindowForModel('fr-vision', {})).toBe(262_144);
    expect(contextWindowForModel('nvidia/nvidia/nemotron-3-ultra-550b-a55b', {})).toBe(1_000_000);
    expect(contextWindowForModel('google/gemini-3.6-flash', {})).toBe(1_048_576);
    expect(contextWindowForModel('mystery-2027-model', {})).toBe(128_000);
    expect(contextWindowForModel('fr-code', { CODE_SPACE_CONTEXT_WINDOW: '131072' })).toBe(131_072);
  });

  it('learns the real limit from a provider overflow error, then uses it', async () => {
    const { contextWindowForModel, learnContextWindow, resetLearnedContextWindows } = await import('../contextWindowManager');
    resetLearnedContextWindows();
    const learned = learnContextWindow('Mystery-Model', new Error("This model's maximum context length is 65,536 tokens. However, you requested 70000 tokens"));
    expect(learned).toBe(65_536);
    expect(contextWindowForModel('mystery-model', {})).toBe(65_536);
    expect(learnContextWindow('other', new Error('rate limited, retry in 20 tokens'))).toBeNull();
    // A body over the gateway's limit names no token count: the window shrinks by a quarter.
    expect(learnContextWindow('fr-code', Object.assign(new Error('413 Request Entity Too Large'), { status: 413 }))).toBe(600_000);
    expect(contextWindowForModel('fr-code', {})).toBe(600_000);
    resetLearnedContextWindows();
  });

  it('sets the compaction threshold from the window, using most of it, below the hard clip', async () => {
    const { compactThresholdTokens, hardContextLimitTokens } = await import('../compactionEngine');
    // 85% of the window less the reply reserve, but always below the hard clip so compaction fires first (audit H3).
    expect(compactThresholdTokens({}, 'fr-code')).toBe(Math.min(Math.floor(800_000 * 0.85) - 4_096, Math.floor(hardContextLimitTokens('fr-code', {}) * 0.9)));
    expect(compactThresholdTokens({}, 'fr-code')).toBeGreaterThan(630_000);
    expect(compactThresholdTokens({}, 'nvidia/nemotron-3-ultra-550b-a55b')).toBeGreaterThan(780_000);
    expect(compactThresholdTokens({}, 'gpt-4.1')).toBeLessThan(hardContextLimitTokens('gpt-4.1', {}));
    expect(compactThresholdTokens({ CODE_SPACE_COMPACT_TOKENS: '50000' }, 'fr-code')).toBe(50_000);
    expect(compactThresholdTokens({})).toBe(100_000);
  });
});

describe('formatEvidenceBody', () => {
  it('shows a file that fits whole, so values inside function bodies are not hidden', () => {
    const content = "import { withRetry } from './retry.mjs';\n\nexport function get(url) {\n  return withRetry(() => fetch(url), { attempts: 5 });\n}\n";
    const body = formatEvidenceBody('src/http/client.mjs', content, { maxFiles: 3, maxCharsPerFile: 800, maxIndexEntries: 50, useSkeleton: true });
    expect(body).toBe(content);
  });
});
