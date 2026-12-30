import { freeRouterModelLadder } from '@/lib/agent/providers/freerouter';

/**
 * Context window management for Codoptic's agent loops.
 *
 * Provides token estimation, model-aware budget allocation, and adaptive evidence
 * reduction so seed messages fit within provider context limits before the first call.
 *
 * Pruning priority when over budget:
 *  1. Halve the repository file index
 *  2. Halve per-file character limits and evidence file count
 *  3. Skeleton mode — replace evidence bodies with signature-only extractions
 */

const CHARS_PER_TOKEN = 3.8;

/**
 * Context windows (tokens) keyed by model-name substring, for families whose window is well known.
 * Matching is longest-key-first (sorted below), so 'gpt-4.1' wins over 'gpt-4' and 'gemini-1.5-pro'
 * over 'gemini-1.5'. A model that is not here is NOT guessed at: it gets the safe default until the
 * provider's own overflow error tells us its real limit (learnContextWindow), or CODE_SPACE_CONTEXT_WINDOW
 * sets it.
 */
const CONTEXT_WINDOW_ENTRIES: ReadonlyArray<readonly [string, number]> = [
  ['gpt-4.1', 1_047_576],
  ['gpt-5', 400_000],
  ['gpt-oss', 128_000],
  ['gpt-4o-mini', 128_000],
  ['gpt-4o', 128_000],
  ['gpt-4-turbo', 128_000],
  ['gpt-4-32k', 32_768],
  ['gpt-35-turbo-16k', 16_384],
  ['gpt-35-turbo', 4_096],
  ['gpt-4', 8_192],
  ['o3-mini', 200_000],
  ['o1-preview', 128_000],
  ['o1-mini', 128_000],
  ['o1', 128_000],
  ['o3', 200_000],
  ['o4-mini', 200_000],
  ['claude-opus-4', 200_000],
  ['claude-sonnet-4', 200_000],
  ['claude-haiku-4', 200_000],
  ['claude-opus-5', 200_000],
  ['claude-sonnet-5', 200_000],
  ['claude-haiku-5', 200_000],
  ['claude-3', 200_000],
  ['claude-2', 100_000],
  ['gemini-1.5-pro', 2_000_000],
  ['gemini-1.5-flash', 1_000_000],
  ['gemini-1.5', 1_000_000],
  ['gemini-2', 1_000_000],
  ['gemini-pro', 32_760],
  ['mistral-large', 128_000],
  ['mistral-small', 32_000],
  ['mistral', 32_000],
  ['llama-3.1', 128_000],
  ['llama-3.3', 128_000],
  ['llama-3', 8_192],
  ['llama', 8_192],
  ['deepseek', 64_000],
  // 2026 families, sizes from FreeRouter's probed catalog (free-router src/lib/models/catalog.ts) and Prophet NIM.md.
  ['nemotron-3-ultra', 1_000_000],
  ['nemotron-3.5-super', 1_000_000],
  ['nemotron-3.5-lightning', 1_000_000],
  ['nemotron-3-nano-omni', 256_000],
  // Asked for a word at the start of 583,432 tokens, it gave it back in 6 s (NVIDIA, 28 Dec 2026).
  ['qwen4-35b-a3b', 580_000],
  ['nemotron-3.5-bolt', 128_000],
  ['laguna', 262_144],
  ['gemini-3', 1_048_576],
  ['gemini-flash-lite-latest', 1_048_576],
  ['gemma-4', 262_144],
  ['glm-5', 1_048_576],
  ['deepseek-v4', 1_048_576],
  ['minimax-m3', 262_144],
  ['ministral', 262_144],
  ['mistral-small-26', 262_144],
  ['north-mini-code', 256_000],
  ['dots-3', 512_000],
  ['step-5', 1_000_000],
  ['matilda', 128_000],
  // FreeRouter aliases: the smallest window among the models each alias routes to, so any upstream fits.
  ['fr-code', 256_000],
  ['fr-vision', 262_144],
  ['fr-quality', 128_000],
  ['fr-fast', 128_000],
  ['fr-auto', 128_000],
];
const CONTEXT_WINDOWS = [...CONTEXT_WINDOW_ENTRIES].sort((a, b) => b[0].length - a[0].length);

/** Limits reported by providers in their own overflow errors, keyed by lower-case model id. */
const learnedWindows = new Map<string, number>();

/**
 * For a model not listed above. Current hosted chat models have at least 128k; a smaller model's own overflow
 * error teaches its real limit (learnContextWindow) on the first oversized request.
 */
const SAFE_DEFAULT_CONTEXT_WINDOW = 128_000;

const OUTPUT_RESERVE = 4_096;
const OVERHEAD_RESERVE = 3_000;

export interface ContextBudget {
  maxFiles: number;
  maxCharsPerFile: number;
  maxIndexEntries: number;
  /** Replace evidence bodies with regex-extracted skeletons to minimize token usage. */
  useSkeleton: boolean;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Most of a prompt FreeRouter can take in one request: Vercel limits a function's request body to 4.5 MB, and a token is
 * about four characters before JSON escaping. Measured 22 Dec 2026: a 3 MB prompt reached Nemotron 3 Ultra through
 * FreeRouter and was answered in 31 s.
 */
const FREE_ROUTER_BODY_WINDOW = 800_000;

export function contextWindowForModel(model: string, env: Record<string, string | undefined> = process.env): number {
  const override = Number(env.CODE_SPACE_CONTEXT_WINDOW);
  if (Number.isFinite(override) && override >= 4_096) return Math.floor(override);
  const lower = model.toLowerCase();
  const learned = learnedWindows.get(lower);
  if (learned) return learned;
  // A FreeRouter text alias is asked for after its preferred model (freeRouterModelLadder), which serves the turn while
  // it can; the alias's own window is its weakest fallback's (fr-code: 256k). Sizing by the alias compacted Ultra's
  // 1M-token runs at 196k. When a fallback cannot take the prompt, its overflow error teaches its real limit.
  const ladder = freeRouterModelLadder(model, env);
  if (ladder.length > 1 && ladder[0] !== model) return Math.min(FREE_ROUTER_BODY_WINDOW, Math.max(contextWindowForModel(ladder[0]!, env), tableWindow(lower)));
  return tableWindow(lower);
}

function tableWindow(lower: string): number {
  const match = CONTEXT_WINDOWS.find(([key]) => lower.includes(key));
  return match?.[1] ?? SAFE_DEFAULT_CONTEXT_WINDOW;
}

/**
 * Read the real limit out of a provider's context-overflow message ("maximum context length is
 * 131072 tokens", "context window of 65536") and remember it for this model. Returns the limit, or
 * null when the message names none. Numbers outside 4k..4M are ignored as unrelated.
 */
export function learnContextWindow(model: string, err: unknown): number | null {
  // A 413 names no token count, and a body over the gateway's limit says nothing about the model's window. It is handled
  // for this request by the overflow steps (isReduciblePromptError), so it never lowers the window kept for the model.
  if (isPayloadTooLarge(err)) return null;
  const message = err instanceof Error ? err.message : String(err ?? '');
  // Only a context-length message teaches a window: a rate limit ("limit of 6000 tokens per minute") names tokens too.
  if (!CONTEXT_LENGTH_WORDS_RE.test(message) || RATE_LIMIT_WORDS_RE.test(message)) return null;
  const match =
    /(?:maximum|max|limit(?:ed)?)\s+(?:context\s+)?(?:length|window|size)?[^0-9]{0,40}?(\d[\d,]{3,8})\s*tokens?/i.exec(message) ??
    /context\s+(?:length|window|size)[^0-9]{0,40}?(\d[\d,]{3,8})/i.exec(message);
  if (!match) return null;
  const value = Number(match[1]!.replace(/,/g, ''));
  if (!Number.isFinite(value) || value < 4_096 || value > 4_000_000) return null;
  learnedWindows.set(model.toLowerCase(), value);
  return value;
}

const CONTEXT_LENGTH_WORDS_RE = /(?:context|prompt)\s+(?:length|window|size)/i;
const RATE_LIMIT_WORDS_RE = /per\s+(?:minute|hour|day|second)|rate[\s-]?limit|quota|\bTPM\b|\bRPM\b/i;

/** True when a window was learned from the provider for this model and has not been raised since. */
export function hasLearnedContextWindow(model: string): boolean {
  return learnedWindows.has(model.toLowerCase());
}

/**
 * A reply that succeeded with a prompt of `tokens` proves the window is at least that big. A learned window smaller than
 * that was wrong (an old error, or a limit that has since grown), so it is raised to what worked.
 */
export function noteContextFit(model: string, tokens: number): void {
  const key = model.toLowerCase();
  const learned = learnedWindows.get(key);
  if (learned !== undefined && Number.isFinite(tokens) && tokens > learned) learnedWindows.set(key, Math.floor(tokens));
}

/** A window the server itself reported, or was asked for (local models). */
export function setContextWindow(model: string, tokens: number): void {
  if (model && Number.isFinite(tokens) && tokens > 0) learnedWindows.set(model.toLowerCase(), Math.floor(tokens));
}

/** Test hook. */
export function resetLearnedContextWindows(): void {
  learnedWindows.clear();
}

/**
 * Computes adaptive evidence limits that fit the model's context window.
 * Falls through progressively more aggressive tiers until one fits.
 */
export function allocateContextBudget(model: string): ContextBudget {
  const window = contextWindowForModel(model);
  const available = window - OUTPUT_RESERVE - OVERHEAD_RESERVE;

  // Token estimate: index entries (~65 chars avg) + evidence (maxCharsPerFile chars each).
  const estimate = (maxFiles: number, maxCharsPerFile: number, maxIndexEntries: number): number =>
    Math.ceil((maxIndexEntries * 65) / CHARS_PER_TOKEN) +
    maxFiles * Math.ceil(maxCharsPerFile / CHARS_PER_TOKEN);

  if (estimate(24, 16_000, 800) <= available) return { maxFiles: 24, maxCharsPerFile: 16_000, maxIndexEntries: 800, useSkeleton: false };
  if (estimate(24, 16_000, 400) <= available) return { maxFiles: 24, maxCharsPerFile: 16_000, maxIndexEntries: 400, useSkeleton: false };
  if (estimate(16, 8_000, 300) <= available) return { maxFiles: 16, maxCharsPerFile: 8_000, maxIndexEntries: 300, useSkeleton: false };
  if (estimate(10, 4_000, 200) <= available) return { maxFiles: 10, maxCharsPerFile: 4_000, maxIndexEntries: 200, useSkeleton: false };
  if (estimate(6, 2_000, 100) <= available) return { maxFiles: 6, maxCharsPerFile: 2_000, maxIndexEntries: 100, useSkeleton: true };
  if (estimate(4, 1_000, 50) <= available) return { maxFiles: 4, maxCharsPerFile: 1_000, maxIndexEntries: 50, useSkeleton: true };
  // Below about 7k tokens the smallest tier above overflows the window; this tier fits an 8k window.
  return { maxFiles: 2, maxCharsPerFile: 800, maxIndexEntries: 30, useSkeleton: true };
}

/**
 * Returns a tighter budget that uses skeleton summaries and halves all limits.
 * Used as the retry budget after a content-filter or context-limit 400 error.
 */
export function fallbackContextBudget(current: ContextBudget): ContextBudget {
  return {
    maxFiles: Math.max(4, Math.floor(current.maxFiles / 2)),
    maxCharsPerFile: Math.max(800, Math.floor(current.maxCharsPerFile / 2)),
    maxIndexEntries: Math.max(50, Math.floor(current.maxIndexEntries / 2)),
    useSkeleton: true,
  };
}

// --- Patterns for TypeScript/JavaScript skeleton extraction ---
const TS_IMPORT_RE = /^import\b/;
const TS_EXPORT_REEXPORT_RE = /^export\s+\{/;
const TS_DECORATOR_RE = /^@\w/;
const TS_DECLARATION_RE = /^(?:export\s+)?(?:(?:async\s+)?function|class|interface|type|enum|const\s+\w+\s*[:=]|let\s+\w+\s*[:=])\b|^(?:(?:public|private|protected|static|readonly|abstract|override|async)\s+)+\w+\s*[(<]|^export\s+default\b/;

// --- Patterns for Python skeleton extraction ---
const PY_KEEP_RE = /^(?:def |async def |class |from .+ import|import |@\w+)/;

/**
 * Extracts a compact skeleton from a source file: imports, exports, type/interface
 * definitions, and function/class signatures. Function bodies are collapsed to `{ ... }`.
 *
 * Handles TypeScript/JavaScript and Python. Other file types are sliced to ~600 chars.
 */
export function skeletonizeFileContent(filePath: string, content: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'py') return skeletonizePython(filePath, content);
  if (['ts', 'tsx', 'js', 'jsx', 'mts', 'cts', 'mjs', 'cjs'].includes(ext)) return skeletonizeTypeScript(filePath, content);
  return `// Skeleton: ${filePath}\n${content.slice(0, 600)}\n// [truncated]`;
}

/**
 * Format a single evidence file body for a seed message.
 *
 * Motivation vs Logic: blindly slicing a large file at `maxCharsPerFile` cuts mid-function and
 * loses the very signatures the agent needs to act. Instead, oversized files are skeletonized
 * (imports/exports/signatures preserved, bodies elided) before any hard cut, so the model keeps a
 * faithful API surface rather than an arbitrary prefix.
 */
export function formatEvidenceBody(filePath: string, content: string, budget: ContextBudget): string {
  // A file that fits is shown whole. A skeleton of a five-line file hid the one argument that mattered
  // (`withRetry(fn, { attempts: 5 })` became `get(url) { ... }`), and the model, believing it had seen
  // the file, answered from the callee's default instead of reading it.
  if (content.length <= budget.maxCharsPerFile) return content;
  const skeleton = skeletonizeFileContent(filePath, content);
  if (skeleton.length <= budget.maxCharsPerFile) return skeleton;
  return `${skeleton.slice(0, budget.maxCharsPerFile)}\n// [skeleton truncated — use read_file for the rest]`;
}

function skeletonizeTypeScript(filePath: string, content: string): string {
  const lines = content.split('\n');
  const kept: string[] = [`// Skeleton: ${filePath}`];
  let braceDepth = 0;
  let inBody = false;

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) {
      if (!inBody) kept.push(line);
      continue;
    }

    if (TS_IMPORT_RE.test(trimmed) || TS_EXPORT_REEXPORT_RE.test(trimmed) || TS_DECORATOR_RE.test(trimmed)) {
      if (!inBody) kept.push(line);
      continue;
    }

    if (TS_DECLARATION_RE.test(trimmed)) {
      if (!inBody) {
        const sigLine = line.trimEnd();
        kept.push(sigLine.endsWith('{') ? `${sigLine} ... }` : sigLine);
        const opens = (line.match(/\{/g)?.length ?? 0);
        const closes = (line.match(/\}/g)?.length ?? 0);
        const net = opens - closes;
        if (net > 0) { braceDepth = net; inBody = true; }
      }
      continue;
    }

    if (inBody) {
      braceDepth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
      if (braceDepth <= 0) {
        braceDepth = 0;
        inBody = false;
        if (trimmed === '}' || trimmed === '};' || trimmed === '})' || trimmed === '});') kept.push(line);
      }
    } else {
      kept.push(line);
    }
  }
  return kept.join('\n');
}

function skeletonizePython(filePath: string, content: string): string {
  const lines = content.split('\n');
  const kept: string[] = [`# Skeleton: ${filePath}`];
  let inBody = false;
  let bodyIndent = 0;

  for (const line of lines) {
    const trimmed = line.trimStart();
    const indent = line.length - trimmed.length;

    if (PY_KEEP_RE.test(trimmed)) {
      kept.push(line);
      inBody = true;
      bodyIndent = indent;
      continue;
    }

    if (inBody) {
      if (trimmed === '' || indent <= bodyIndent) { inBody = false; }
      else { continue; }
    }

    if (!inBody) kept.push(line);
  }
  return kept.join('\n');
}

/** True when the error signals the prompt exceeded the model's context window. */
/** The gateway refused the request body as too large (HTTP 413; Vercel functions take at most 4.5 MB). */
function isPayloadTooLarge(err: unknown): boolean {
  return (err as { status?: number } | undefined)?.status === 413;
}

export function isContextLimitError(err: unknown): boolean {
  if (isPayloadTooLarge(err)) return true;
  if (!(err instanceof Error)) return false;
  return /context.{0,40}(length|limit|window|exceeded|too.{0,15}long)|maximum.{0,25}token|reduce.{0,20}(input|length|size)|tokens.{0,25}(exceed|over|maximum)/i.test(err.message);
}

/** True when Azure OpenAI's content management policy filtered the request. */
export function isContentFilterError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  return /content.{0,40}(filter|policy|management|blocked|flagged|filtered)|ResponsibleAI|content_filter/i.test(msg);
}

/** True when a 400 can be mitigated by reducing or skeletonizing the prompt payload. */
export function isReduciblePromptError(err: unknown): boolean {
  return isContextLimitError(err) || isContentFilterError(err);
}

/**
 * The thread still does not fit after every shrink step (audit H5). Carries the provider's error as its cause; the
 * user sees the message, and the run ends instead of looping.
 */
export class ContextOverflowError extends Error {
  constructor(cause: unknown) {
    super('The conversation is still too long for this model after shrinking it. Start a new message, or use a model with a larger context window.', { cause });
    this.name = 'ContextOverflowError';
  }
}

