/**
 * Agent tools backed by FreeRouter services: web search, page extraction, deep
 * research, semantic code search (keyword recall, ranked by NVIDIA rerank or dense embeddings), image analysis,
 * document OCR, image generation, and calibrated decisions.
 *
 * Kept out of toolExecutor.ts so the executor stays a dispatcher. The executor passes
 * a host with its permission gate and artifact writer.
 */
import { untrustedFrame } from '@/lib/security/untrustedFrame';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolCall, ToolSpec } from '@/lib/agent/providers';
import {
  analyzeImages,
  decide,
  extractUrl,
  freeRouterConfigured,
  generateImage,
  IMAGE_MODELS,
  ocrDocument,
  embed,
  rerank,
} from '@/lib/agent/freerouter/client';
import { deepResearchStream, webSearch, type ResearchStreamEvent } from '@/lib/agent/freerouter/client';
import { checkCitations } from '@/lib/search/citations';
import { assertPublicUrl } from '@/lib/research/publicUrl';
import { RESEARCH_TOOL_SPECS, runDeepResearchTool, runResearchFollowup, runResearchReport } from '@/lib/research/tools';
import { SearchUnavailableError, searchWeb } from '@/lib/search/webSearch';
import { anyOwnSearchKey, readDuckDuckGoEnabled, type OwnSearchProvider } from '@/lib/search/store';
import { listRepositoryFiles, normalizeContextPath, resolveWorkspacePath } from './repoMap';
import type { CodeAgentContext, ToolExecutionResult } from './toolExecutor';

const MAX_OUTPUT = 12_000;

export const FREE_ROUTER_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'web_search',
    description:
      'Search the live web: the person\'s own Exa, Tavily, Brave or Firecrawl keys first, then FreeRouter, then DuckDuckGo if it is switched on. Returns titles, URLs, dates and highlights, and says which backend answered and any option it could not apply. Set readTop (1-5) to also read the top result pages as Markdown. Use for current docs, error messages, release notes and library APIs newer than your training data.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query, max 2000 chars.' },
        numResults: { type: 'number', description: '1-10, default 5.' },
        includeDomains: { type: 'array', items: { type: 'string' }, description: 'Restrict to these domains, e.g. ["nextjs.org"].' },
        excludeDomains: { type: 'array', items: { type: 'string' }, description: 'Leave out these domains, e.g. ["reddit.com"]. Not every provider can apply it; the result says so.' },
        startDate: { type: 'string', description: 'Only results published on or after this day, YYYY-MM-DD.' },
        contents: { type: 'string', enum: ['highlights', 'text', 'none'], description: 'highlights (default) gives snippets; text gives page text where the provider can; none gives links only.' },
        readTop: { type: 'number', description: 'Read the top N pages (0-5). Default 0.' },
        provider: { type: 'string', enum: ['exa', 'tavily', 'brave', 'firecrawl'] },
      },
      required: ['query'],
    },
  },
  {
    name: 'fetch_url',
    description: 'Fetch one public http(s) URL and return its readable content as Markdown. Private, localhost and file URLs are refused.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' }, maxChars: { type: 'number', description: '1000-50000, default 12000.' } },
      required: ['url'],
    },
  },
  {
    name: 'deep_research',
    description:
      'Research a question across several sources and return a cited report, with a Research page to open. It plans 3-8 lanes, reads pages in parallel, checks every cited sentence against the page text, and lists what it could not confirm and where sources disagree. Takes minutes. Use for open questions that need several sources, such as comparing libraries or current best practice. Set sources to ["web", "docs/"] to add a folder inside the project; ["docs/"] alone uses no web search. engine "quick" is a single FreeRouter answer for a one-fact question.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        sources: { type: 'array', items: { type: 'string' }, description: 'Default ["web"]. Add a folder inside the project, e.g. "docs/".' },
        engine: { type: 'string', enum: ['lanes', 'quick'], description: 'lanes (default) runs the full research. quick is one FreeRouter answer.' },
        depth: { type: 'string', enum: ['quick', 'standard', 'deep'], description: 'Only for engine quick.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'semantic_search',
    description:
      'Find the code most relevant to a natural-language question (e.g. "where are session tokens refreshed?"). Gathers keyword candidates from the workspace, then ranks code chunks with a neural reranker. Use when you do not know the identifier to grep for.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        glob: { type: 'string', description: 'Optional path filter, e.g. "lib/**/*.ts".' },
        topK: { type: 'number', description: '1-20, default 8.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'analyze_image',
    description:
      'Look at an image (workspace PNG/JPEG/WebP/GIF path, or a public https URL) and answer a question about it: UI screenshots, diagrams, error dialogs, design mocks.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, url: { type: 'string' }, prompt: { type: 'string' } },
      required: ['prompt'],
    },
  },
  {
    name: 'ocr_document',
    description: 'Extract text as Markdown from a workspace PDF (max 30 pages, under 4 MB) or a PNG/JPEG scan.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'generate_image',
    description: 'Generate a JPEG image from a text prompt and save it in the workspace (for placeholders, icons, illustrations). Writes a file, so it follows the edit approval policy.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        path: { type: 'string', description: 'Workspace path ending in .jpg or .jpeg.' },
        model: { type: 'string', enum: [...IMAGE_MODELS] },
        size: { type: 'string', description: 'FLUX.2 only, e.g. 1024x768.' },
      },
      required: ['prompt', 'path'],
    },
  },
  {
    name: 'decide',
    description:
      'Get a calibrated probability (0-1) that a yes/no statement is true given evidence. Use for judgement calls you want a second opinion on, such as "Is this change backwards compatible?".',
    inputSchema: {
      type: 'object',
      properties: { question: { type: 'string' }, evidence: { type: 'string' } },
      required: ['question', 'evidence'],
    },
  },
  ...RESEARCH_TOOL_SPECS,
];

export const FREE_ROUTER_TOOL_NAMES = new Set(FREE_ROUTER_TOOL_SPECS.map((spec) => spec.name));
/** Tools that only read (safe in every autonomy mode, including Ask and Plan). */
export const FREE_ROUTER_READ_TOOL_NAMES = new Set(['web_search', 'fetch_url', 'deep_research', 'semantic_search', 'analyze_image', 'ocr_document', 'decide', 'research_followup', 'research_report']);

export interface FreeRouterToolHost {
  /** Permission gate for a mutating tool. Returns a result to stop with, or null to proceed. */
  gate(call: ToolCall, ctx: CodeAgentContext, toolName: string): Promise<ToolExecutionResult | null>;
  storeArtifact(ctx: CodeAgentContext, kind: 'docs_page' | 'large_file' | 'grep_result', content: string, summary: string): Promise<string>;
}

export async function executeFreeRouterTool(call: ToolCall, ctx: CodeAgentContext, host: FreeRouterToolHost): Promise<ToolExecutionResult> {
  // web_search also works with the person's own search keys, or with DuckDuckGo switched on.
  const ownSearch = (await anyOwnSearchKey()) || (await readDuckDuckGoEnabled());
  const searchWithoutFreeRouter = call.name === 'web_search' && ownSearch;
  // Deep research and its follow-up search and read with the person's own keys too; only the quick engine needs FreeRouter.
  const researchWithoutFreeRouter = ownSearch && (call.name === 'research_followup' || (call.name === 'deep_research' && call.input.engine !== 'quick'));
  // A stored report is read on this machine, so it needs no FreeRouter.
  if (call.name !== 'semantic_search' && call.name !== 'research_report' && !freeRouterConfigured() && !searchWithoutFreeRouter && !researchWithoutFreeRouter) {
    return { content: `${call.name} needs FreeRouter. Set FREE_ROUTER_API_KEY in .env.local.`, isError: true, recoverable: false };
  }
  const opts = { signal: ctx.signal };
  try {
    switch (call.name) {
      case 'web_search':
        return await runWebSearch(call, ctx, host, opts);
      case 'fetch_url':
        return await runFetchUrl(call, ctx, host, opts);
      case 'deep_research':
        if (call.input.engine === 'quick') return await runDeepResearch(call, ctx, host, opts);
        return await runDeepResearchTool(call, ctx);
      case 'research_followup':
        return await runResearchFollowup(call, ctx);
      case 'research_report':
        return await runResearchReport(call);
      case 'semantic_search':
        return await runSemanticSearch(call, ctx, opts);
      case 'analyze_image':
        return await runAnalyzeImage(call, ctx, opts);
      case 'ocr_document':
        return await runOcr(call, ctx, host, opts);
      case 'generate_image':
        return await runGenerateImage(call, ctx, host, opts);
      case 'decide':
        return await runDecide(call, opts);
      default:
        return { content: `Unknown FreeRouter tool ${call.name}`, isError: true, recoverable: true };
    }
  } catch (err) {
    if ((err as { name?: string }).name === 'AbortError') throw err;
    return { content: `${call.name} failed: ${describeError(err)}`, isError: true, recoverable: true };
  }
}

/**
 * research_web compatibility: queries go to web search with page reads, URLs to
 * extraction, githubRepo to the GitHub REST API. Replaces the old Python fetcher,
 * which opened any URL (file:// and private addresses included).
 */
export async function executeResearchWeb(call: ToolCall, ctx: CodeAgentContext, host: FreeRouterToolHost): Promise<ToolExecutionResult> {
  const queries = strings(call.input.queries).slice(0, 4);
  const urls = strings(call.input.urls).slice(0, 4);
  const githubRepo = str(call.input.githubRepo);
  if (!queries.length && !urls.length && !githubRepo) {
    return { content: 'research_web requires at least one query, URL, or githubRepo.', isError: true, recoverable: true };
  }
  if (!freeRouterConfigured() && (queries.length || urls.length)) {
    return { content: 'research_web needs FreeRouter. Set FREE_ROUTER_API_KEY in .env.local.', isError: true, recoverable: false };
  }
  const maxChars = clampInt(call.input.maxChars, 1000, 20_000, 6000);
  const sections: string[] = [];
  const opts = { signal: ctx.signal };
  const settled = await Promise.allSettled([
    ...queries.map(async (query) => {
      const res = await webSearch({ query, numResults: clampInt(call.input.maxResults, 1, 8, 5), readResults: 2, readMaxChars: maxChars }, opts);
      return formatSearch(query, res.data, maxChars);
    }),
    ...urls.map(async (url) => {
      assertPublicUrl(url);
      const page = await extractUrl(url, opts);
      return `## ${page.title ?? url}\n${page.final_url}\n\n${page.content.slice(0, maxChars)}`;
    }),
    ...(githubRepo ? [githubSummary(githubRepo, ctx.signal)] : []),
  ]);
  for (const result of settled) sections.push(result.status === 'fulfilled' ? result.value : `(failed: ${describeError(result.reason)})`);
  return finish(ctx, host, 'docs_page', sections.join('\n\n---\n\n'), `research_web: ${[...queries, ...urls, githubRepo].filter(Boolean).join(', ').slice(0, 120)}`);
}

/* ------------------------------------------------------------------ implementations */

type Opts = { signal?: AbortSignal };

const SEARCH_PROVIDERS: readonly string[] = ['exa', 'tavily', 'brave', 'firecrawl'];

async function runWebSearch(call: ToolCall, ctx: CodeAgentContext, host: FreeRouterToolHost, opts: Opts): Promise<ToolExecutionResult> {
  const query = str(call.input.query).trim();
  if (!query) return { content: 'web_search requires "query".', isError: true, recoverable: true };
  const provider = str(call.input.provider);
  if (provider && !SEARCH_PROVIDERS.includes(provider)) {
    return { content: `web_search provider must be one of ${SEARCH_PROVIDERS.join(', ')}, got "${provider}".`, isError: true, recoverable: true };
  }
  const startDate = str(call.input.startDate).trim();
  if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    return { content: 'web_search startDate must be a day as YYYY-MM-DD.', isError: true, recoverable: true };
  }
  const contents = (['highlights', 'text', 'none'] as const).find((c) => c === call.input.contents);
  const readTop = clampInt(call.input.readTop, 0, 5, 0);
  let outcome;
  try {
    outcome = await searchWeb(
      {
        query,
        provider: provider ? (provider as OwnSearchProvider) : undefined,
        numResults: clampInt(call.input.numResults, 1, 10, 5),
        includeDomains: strings(call.input.includeDomains),
        excludeDomains: strings(call.input.excludeDomains),
        startDate: startDate || undefined,
        contents,
        readTop,
        readMaxChars: 8000,
      },
      opts,
    );
  } catch (err) {
    if (err instanceof SearchUnavailableError) {
      return { content: `web_search failed: ${err.message} Add a key in Settings, Search, or set EXA_API_KEY and the others in .env.local.`, isError: true, recoverable: true };
    }
    throw err;
  }
  const header = [`Searched with ${outcome.backend}.`, ...outcome.notes.map((n) => `Not applied: ${n}`), ...(outcome.attempts.length ? [`Earlier attempts: ${outcome.attempts.join(' ')}`] : [])];
  return finish(ctx, host, 'docs_page', `${header.join('\n')}\n\n${formatSearch(query, outcome.results, 8000)}`, `web_search: ${query.slice(0, 100)}`);
}

async function runFetchUrl(call: ToolCall, ctx: CodeAgentContext, host: FreeRouterToolHost, opts: Opts): Promise<ToolExecutionResult> {
  const url = str(call.input.url).trim();
  assertPublicUrl(url);
  const page = await extractUrl(url, opts);
  const maxChars = clampInt(call.input.maxChars, 1000, 50_000, 12_000);
  const body = [
    `# ${page.title ?? page.final_url}`,
    `URL: ${page.final_url}${page.published_time ? ` · published ${page.published_time}` : ''}`,
    page.warning ? `Warning: ${page.warning}` : '',
    '',
    page.content.slice(0, maxChars),
    page.content.length > maxChars ? `\n…[${page.content.length - maxChars} more chars]` : '',
  ]
    .filter((line) => line !== '')
    .join('\n');
  return finish(ctx, host, 'docs_page', body, `fetch_url: ${page.final_url}`);
}

async function runDeepResearch(call: ToolCall, ctx: CodeAgentContext, host: FreeRouterToolHost, opts: Opts): Promise<ToolExecutionResult> {
  const query = str(call.input.query).trim();
  if (!query) return { content: 'deep_research requires "query".', isError: true, recoverable: true };
  const depth = (['quick', 'standard', 'deep'] as const).find((d) => d === call.input.depth) ?? 'quick';
  await ctx.emitRuntime('tool.stdout', { tool: 'deep_research', message: `Researching (${depth}): ${query.slice(0, 120)}` });
  let last = '';
  const res = await deepResearchStream(
    { query, depth },
    async (event) => {
      const step = describeResearchStep(event);
      if (!step || step === last) return;
      last = step;
      await ctx.emitRuntime('tool.stdout', { tool: 'deep_research', message: step });
    },
    opts,
  );
  const sources = res.sources.map((s) => `[${s.id}] ${s.title ?? ''} ${s.url}`).join('\n');
  const degraded = res.degraded?.length ? `\n\nDegraded: ${res.degraded.map((d) => (d.detail ? `${d.code} (${d.detail})` : d.code)).join(', ')}` : '';
  const gaps = (res.coverage ?? [])
    .filter((c) => c.status && !/^(ok|covered|complete|completed|done|sufficient)$/i.test(c.status))
    .map((c) => `[${c.id ?? '?'}] ${c.status}${c.note ? `: ${c.note}` : ''}`);
  const coverage = gaps.length ? `\n\nCoverage gaps: ${gaps.join('; ')}` : '';
  const problems = checkCitations(res.report, res.sources);
  const citations = `\n\n## Citation check\n${problems.length ? problems.map((line) => `- ${line}`).join('\n') : 'Every [n] marker matches a source, and every source loaded.'}`;
  return finish(ctx, host, 'docs_page', `${res.report}\n\n## Sources\n${sources}${coverage}${degraded}${citations}`, `deep_research: ${query.slice(0, 100)}`);
}

/** A short line for the run's progress, or null for events that need no line (heartbeats). */
function describeResearchStep(event: ResearchStreamEvent): string | null {
  const data = event.data && typeof event.data === 'object' ? (event.data as { message?: unknown; phase?: unknown }) : {};
  switch (event.event) {
    case 'plan':
      return 'Planning the research';
    case 'phase':
      return typeof data.phase === 'string' ? `Stage: ${data.phase}` : null;
    case 'search':
    case 'sources':
      return 'Searching the web';
    case 'read':
    case 'notes':
      return 'Reading sources';
    case 'verify':
    case 'decision':
      return 'Checking the evidence';
    case 'draft':
      return 'Writing the report';
    case 'review':
      return 'Reviewing the draft';
    case 'status':
      return typeof data.message === 'string' ? data.message.slice(0, 160) : null;
    default:
      return null;
  }
}

const CHUNK_LINES = 60;
/** How long one semantic_search may scan before it reports what it covered. */
const DEFAULT_SEMANTIC_SCAN_MS = 20_000;

function semanticScanBudgetMs(): number {
  const value = process.env.CODE_SPACE_SEMANTIC_SCAN_MS;
  const parsed = value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_SEMANTIC_SCAN_MS;
}
const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'is', 'are', 'where', 'what', 'how', 'which', 'does', 'do', 'for', 'with', 'that', 'this', 'it', 'be', 'on', 'by', 'from', 'when', 'who', 'why', 'get', 'set']);

type Candidate = { path: string; start: number; text: string; score: number };

/** How long the neural reranker may take before dense embeddings rank instead (NIM rerank hung for 120 s on 22 Dec 2026). */
const RERANK_DEADLINE_MS = 15_000;

function deadlineSignal(parent: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Rank recalled chunks by meaning: the neural reranker first, then dense embeddings (query against each chunk), and
 * keyword order only when neither service answers. Each step has its own deadline, so a stalled service costs
 * seconds, not minutes, and the result names the method that ranked it.
 */
async function rankCandidates(
  query: string,
  pool: Candidate[],
  topK: number,
  termCount: number,
  opts: Opts,
): Promise<{ ranked: Array<{ c: Candidate; score: number }>; method: string }> {
  const docs = pool.map((c) => `${c.path}:${c.start}\n${c.text}`);
  const failures: string[] = [];
  if (freeRouterConfigured()) {
    // One deadline for the whole step, not per key: a hung upstream would otherwise cost the deadline once per key.
    let signal = deadlineSignal(opts.signal, RERANK_DEADLINE_MS);
    try {
      const results = await rerank({ query, documents: docs, topN: topK }, { ...opts, signal, timeoutMs: RERANK_DEADLINE_MS });
      return { ranked: results.map((r) => ({ c: pool[r.index]!, score: r.relevance_score })), method: 'neural rerank' };
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      failures.push(`rerank: ${signal.aborted ? `no answer in ${Math.round(RERANK_DEADLINE_MS / 1000)} s` : describeError(err).slice(0, 50)}`);
    }
    signal = deadlineSignal(opts.signal, 30_000);
    try {
      const vectors = await embed({ input: [query, ...docs.slice(0, 63).map((d) => d.slice(0, 8_000))] }, { ...opts, signal, timeoutMs: 30_000 });
      const [q, ...rest] = vectors;
      if (q && rest.length) {
        const ranked = rest.map((v, i) => ({ c: pool[i]!, score: cosine(q, v) })).sort((x, y) => y.score - x.score);
        return { ranked, method: `dense embeddings${failures.length ? ` (${failures[0]})` : ''}` };
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      failures.push(`embeddings: ${signal.aborted ? `no answer in ${Math.round(30_000 / 1000)} s` : describeError(err).slice(0, 50)}`);
    }
  } else {
    failures.push('FreeRouter not configured');
  }
  return {
    ranked: pool.slice(0, topK).map((c) => ({ c, score: c.score / Math.max(1, termCount) })),
    method: `keyword order (${failures.join('; ')})`,
  };
}

async function runSemanticSearch(call: ToolCall, ctx: CodeAgentContext, opts: Opts): Promise<ToolExecutionResult> {
  const query = str(call.input.query).trim();
  if (!query) return { content: 'semantic_search requires "query".', isError: true, recoverable: true };
  const topK = clampInt(call.input.topK, 1, 20, 8);
  const glob = str(call.input.glob);
  const terms = Array.from(
    new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9_]+/)
        .filter((t) => t.length > 2 && !STOP_WORDS.has(t)),
    ),
  );
  let files = await listRepositoryFiles(ctx.root);
  if (glob) {
    const matcher = globToRegExp(glob);
    files = files.filter((f) => matcher.test(f));
  }
  // Recall: score 60-line chunks by distinct query terms (identifiers split on case too).
  let candidates: Array<{ path: string; start: number; text: string; score: number }> = [];
  let matched = 0;
  let scanned = 0;
  const budgetMs = semanticScanBudgetMs();
  const deadline = Date.now() + budgetMs;
  // Every file is considered. A very large project is cut off by time, not by a silent count, and the result says so.
  for (const file of files) {
    if (scanned % 25 === 0 && Date.now() >= deadline) break;
    scanned += 1;
    const abs = await resolveWorkspacePath(ctx.root, file);
    if (!abs) continue;
    let content: string;
    try {
      const stat = await fs.stat(abs);
      if (stat.size > 300_000) continue;
      content = await fs.readFile(abs, 'utf8');
    } catch {
      continue;
    }
    const lines = content.split('\n');
    const pathLower = file.toLowerCase();
    for (let start = 0; start < lines.length; start += CHUNK_LINES / 2) {
      const text = lines.slice(start, start + CHUNK_LINES).join('\n');
      const hay = `${pathLower}\n${splitIdentifiers(text).toLowerCase()}`;
      let score = 0;
      for (const term of terms) if (hay.includes(term)) score += pathLower.includes(term) ? 2 : 1;
      if (score > 0) {
        candidates.push({ path: file, start: start + 1, text, score });
        matched += 1;
      }
      if (start + CHUNK_LINES >= lines.length) break;
    }
    // Keep memory flat on a large project: only the best chunks can reach the pool.
    if (candidates.length > 3_000) candidates = candidates.sort((a, b) => b.score - a.score).slice(0, 600);
  }
  const cutOff = scanned < files.length ? `Scanned ${scanned} of ${files.length} files before the ${budgetMs / 1000} s time limit; narrow it with glob to search the rest.\n` : '';
  if (!candidates.length) return { content: `No code matched any term of "${query}". Try search_text with a specific identifier.${cutOff ? `\n${cutOff.trim()}` : ''}` };
  candidates.sort((a, b) => b.score - a.score);
  const pool = candidates.slice(0, 60);
  const { ranked, method } = await rankCandidates(query, pool, topK, terms.length, opts);
  const out = ranked
    .slice(0, topK)
    .map(({ c, score }) => {
      const end = c.start + c.text.split('\n').length - 1;
      const preview = c.text.split('\n').slice(0, 25).join('\n');
      return `### ${c.path}:${c.start}-${end} (score ${score.toFixed(3)})\n${preview}`;
    })
    .join('\n\n');
  return { content: clip(`semantic_search (${method}, ${matched} candidate chunks)\n${cutOff}\n${out}`) };
}

const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

async function runAnalyzeImage(call: ToolCall, ctx: CodeAgentContext, opts: Opts): Promise<ToolExecutionResult> {
  const prompt = str(call.input.prompt).trim();
  if (!prompt) return { content: 'analyze_image requires "prompt".', isError: true, recoverable: true };
  let url = str(call.input.url).trim();
  const rel = str(call.input.path).trim();
  if (rel) {
    const abs = await resolveWorkspacePath(ctx.root, rel);
    if (!abs) return { content: `Image path is outside the workspace or missing: ${rel}`, isError: true, recoverable: true };
    const mime = IMAGE_MIME[path.extname(abs).toLowerCase()];
    if (!mime) return { content: 'analyze_image supports .png, .jpg, .jpeg, .webp and .gif files.', isError: true, recoverable: true };
    const bytes = await fs.readFile(abs);
    if (bytes.byteLength > 3_500_000) return { content: 'Image is larger than 3.5 MB; resize it first.', isError: true, recoverable: true };
    url = `data:${mime};base64,${bytes.toString('base64')}`;
  } else if (url) {
    assertPublicUrl(url);
  } else {
    return { content: 'analyze_image requires "path" or "url".', isError: true, recoverable: true };
  }
  const res = await analyzeImages({ prompt, images: [{ url }] }, opts);
  return { content: clip(`[${res.model}]\n${res.text || '(the vision model returned no text)'}`) };
}

async function runOcr(call: ToolCall, ctx: CodeAgentContext, host: FreeRouterToolHost, opts: Opts): Promise<ToolExecutionResult> {
  const rel = str(call.input.path).trim();
  const abs = rel ? await resolveWorkspacePath(ctx.root, rel) : null;
  if (!abs) return { content: `ocr_document needs a workspace file path; got "${rel}".`, isError: true, recoverable: true };
  const ext = path.extname(abs).toLowerCase();
  const mime = ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : null;
  if (!mime) return { content: 'ocr_document supports .pdf, .png, .jpg and .jpeg.', isError: true, recoverable: true };
  const bytes = await fs.readFile(abs);
  const res = await ocrDocument({ bytes: new Uint8Array(bytes), filename: path.basename(abs), mime }, opts);
  const failed = res.failed_pages.length ? `\n\nFailed pages: ${res.failed_pages.map((p) => `${p.page} (${p.reason})`).join(', ')}` : '';
  return finish(ctx, host, 'large_file', `# OCR: ${rel} (${res.page_count} pages)\n\n${res.markdown || '(no text found)'}${failed}`, `ocr_document: ${rel}`);
}

async function runGenerateImage(call: ToolCall, ctx: CodeAgentContext, host: FreeRouterToolHost, opts: Opts): Promise<ToolExecutionResult> {
  const prompt = str(call.input.prompt).trim();
  const rel = normalizeContextPath(str(call.input.path));
  if (!prompt || !rel) return { content: 'generate_image requires "prompt" and "path".', isError: true, recoverable: true };
  if (!/\.jpe?g$/i.test(rel)) return { content: 'generate_image writes JPEG; use a .jpg or .jpeg path.', isError: true, recoverable: true };
  const parentRel = path.posix.dirname(rel);
  const parentAbs = await resolveWorkspacePath(ctx.root, parentRel === '.' ? '' : parentRel, { allowMissing: true });
  // Resolve the file itself too: an existing leaf symlink pointing outside the project must not be written through.
  const targetAbs = await resolveWorkspacePath(ctx.root, rel, { allowMissing: true });
  if (!parentAbs || !targetAbs) return { content: `generate_image path escapes the workspace: ${rel}`, isError: true, recoverable: true };
  const blocked = await host.gate(call, ctx, 'generate_image');
  if (blocked) return blocked;
  const model = (IMAGE_MODELS as readonly string[]).includes(str(call.input.model)) ? (str(call.input.model) as (typeof IMAGE_MODELS)[number]) : undefined;
  const image = await generateImage({ prompt, model, size: str(call.input.size) || undefined }, opts);
  const target = targetAbs;
  await fs.mkdir(parentAbs, { recursive: true });
  const bytes = Buffer.from(image.b64, 'base64');
  await fs.writeFile(target, bytes);
  await ctx.emitRuntime('file.created', { path: rel, bytes: bytes.byteLength, generatedBy: image.model });
  return { content: `Saved ${bytes.byteLength} byte JPEG to ${rel} (${image.model}).` };
}

async function runDecide(call: ToolCall, opts: Opts): Promise<ToolExecutionResult> {
  const question = str(call.input.question).trim();
  const evidence = str(call.input.evidence).trim();
  if (!question || !evidence) return { content: 'decide requires "question" and "evidence".', isError: true, recoverable: true };
  const [answer] = await decide({ evidence, questions: [{ instructions: question }] }, opts);
  const p = typeof answer?.probability === 'number' ? answer.probability : NaN;
  return { content: Number.isFinite(p) ? `P(yes) = ${p.toFixed(3)} for: ${question}` : `No usable decision returned: ${JSON.stringify(answer)}` };
}

/* ------------------------------------------------------------------ helpers */

async function githubSummary(repo: string, signal?: AbortSignal): Promise<string> {
  const slug = repo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').split('/').slice(0, 2).join('/');
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) throw new Error(`Not a GitHub owner/repo: ${repo}`);
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'codoptic-agent' };
  const timeout = AbortSignal.timeout(20_000);
  const s = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const meta = await fetch(`https://api.github.com/repos/${slug}`, { headers, signal: s });
  if (!meta.ok) throw new Error(`GitHub API ${meta.status} for ${slug}`);
  const info = (await meta.json()) as Record<string, unknown>;
  let readme = '';
  const r = await fetch(`https://api.github.com/repos/${slug}/readme`, { headers: { ...headers, Accept: 'application/vnd.github.raw' }, signal: s });
  if (r.ok) readme = (await r.text()).slice(0, 6000);
  return [
    `## GitHub ${slug}`,
    `${String(info.description ?? '')}`,
    `Stars ${info.stargazers_count} · language ${info.language} · default branch ${info.default_branch} · updated ${info.pushed_at} · license ${(info.license as { spdx_id?: string } | null)?.spdx_id ?? 'n/a'}`,
    readme ? `\n### README (first 6000 chars)\n${readme}` : '',
  ].join('\n');
}

function formatSearch(query: string, results: Array<{ index: number; title: string | null; url: string; published_date: string | null; highlights?: unknown; text?: string | null; page?: { content: string; truncated: boolean; warning?: string }; page_error?: { code: string }; sources?: string[]; tier_label?: string }>, maxPageChars: number): string {
  const lines = [`## Search: ${query}`];
  for (const r of results) {
    const highlights = Array.isArray(r.highlights) ? r.highlights.join(' … ') : typeof r.highlights === 'string' ? r.highlights : r.text ?? '';
    lines.push(`\n[${r.index + 1}] ${r.title ?? '(untitled)'}\n${r.url}${r.published_date ? ` · ${r.published_date.slice(0, 10)}` : ''}${r.tier_label ? ` · ${r.tier_label}` : ''}${r.sources?.length ? ` · found by ${r.sources.join(', ')}` : ''}`);
    if (highlights) lines.push(String(highlights).slice(0, 600));
    if (r.page?.content) lines.push(`\n${untrustedFrame(`${r.page.content.slice(0, maxPageChars)}${r.page.truncated ? '\n…[truncated]' : ''}`, 'page')}`);
    else if (r.page_error) lines.push(`(page not read: ${r.page_error.code})`);
  }
  return lines.join('\n');
}

async function finish(ctx: CodeAgentContext, host: FreeRouterToolHost, kind: 'docs_page' | 'large_file' | 'grep_result', content: string, summary: string): Promise<ToolExecutionResult> {
  // Treat fetched web text as data: label it so prompt-injected instructions are not obeyed.
  const labelled = kind === 'docs_page' ? untrustedFrame(content) : content;
  if (labelled.length <= MAX_OUTPUT) return { content: labelled };
  const artifactId = await host.storeArtifact(ctx, kind, labelled, summary);
  return {
    content: `${labelled.slice(0, MAX_OUTPUT)}\n…[truncated ${labelled.length - MAX_OUTPUT} chars; read the rest with read_artifact id=${artifactId}]`,
    artifactId,
  };
}

export { assertPublicUrl } from '@/lib/research/publicUrl';

function splitIdentifiers(text: string): string {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
}

function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else if (ch === '{') re += '(?:';
    else if (ch === '}') re += ')';
    else if (ch === ',') re += '|';
    else re += ch.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function describeError(err: unknown): string {
  const status = (err as { status?: number })?.status;
  const message = err instanceof Error ? err.message : String(err);
  return status && !message.startsWith(String(status)) ? `HTTP ${status}: ${message}` : message;
}

function clip(text: string): string {
  return text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n…[truncated ${text.length - MAX_OUTPUT} chars]` : text;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;
}
