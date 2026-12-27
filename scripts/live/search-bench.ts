/**
 * The same questions asked of each search source, scored by whether the page that answers them is in the first five.
 * Run: npx tsx --env-file=.env.local scripts/live/search-bench.ts [searxng address]
 */
import { webSearch as freeRouterSearch } from '@/lib/agent/freerouter/client';
import { duckDuckGoSearch } from '@/lib/search/duckduckgo';

const QUESTIONS: Array<[question: string, answer: RegExp]> = [
  ['next.js cacheComponents configuration', /nextjs\.org\/docs/],
  ['MusicXML time-modification element triplet', /musicxml\.com|w3\.org.*musicxml/i],
  ['sqlite write-ahead logging checkpoint', /sqlite\.org\/wal/],
  ['git worktree remove force untracked files', /git-scm\.com\/docs\/git-worktree/],
  ['RFC 9457 problem details for HTTP APIs', /rfc-editor\.org|datatracker\.ietf\.org/],
  ['WebAuthn userVerification required meaning', /w3\.org|developer\.mozilla\.org|webauthn\.guide|webauthn\.wtf/],
  ['CSS scroll-driven animations animation-timeline', /developer\.mozilla\.org/],
  ['postgres EXPLAIN ANALYZE BUFFERS option', /postgresql\.org\/docs/],
  ['Model Context Protocol authorization specification', /modelcontextprotocol\.io/],
  ['Swift ScreenCaptureKit SCStream documentation', /developer\.apple\.com/],
  ['Cloudflare Tunnel quick tunnels limitations SSE', /developers\.cloudflare\.com/],
  ['Chrome extension debugger API permission warning', /developer\.chrome\.com/],
  ['Python asyncio TaskGroup exception handling', /docs\.python\.org/],
  ['Rust Pin and Unpin explained', /doc\.rust-lang\.org|rust-lang\.github\.io/],
  ['vitest shard option maxWorkers', /vitest\.dev/],
  ['Tailwind CSS arbitrary values syntax', /tailwindcss\.com\/docs|v3\.tailwindcss\.com/],
  ['who won the 2022 FIFA World Cup final penalty score', /fifa\.com|wikipedia\.org|bbc\.|espn\./],
  ['boiling point of nitrogen in kelvin', /wikipedia\.org|nist\.gov|britannica\.com|rsc\.org/],
  ['Australian Privacy Principles list OAIC', /oaic\.gov\.au/],
  ['Attention Is All You Need paper', /arxiv\.org\/(abs|pdf|html)\/1706\.03762|neurips\.cc/],
];

type Ask = (question: string) => Promise<string[]>;
const searxng = (base: string): Ask => async (question) => {
  const answer = await fetch(`${base}/search?${new URLSearchParams({ q: question, format: 'json' })}`, { signal: AbortSignal.timeout(20_000) });
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
  return ((await answer.json()) as { results: Array<{ url: string }> }).results.map((hit) => hit.url);
};
const sources: Array<[name: string, ask: Ask, gapMs: number]> = [
  ['SearXNG', searxng(process.argv[2] ?? 'http://127.0.0.1:8899'), 500],
  ['DuckDuckGo', async (question) => (await duckDuckGoSearch(question)).map((hit) => hit.url), 2_500],
  ['FreeRouter', async (question) => (await freeRouterSearch({ query: question, numResults: 10 })).data.map((hit) => hit.url), 0],
];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
void Promise.all(sources.map(async ([name, ask, gap]) => {
  let right = 0;
  const times: number[] = [];
  const failed: string[] = [];
  const missed: string[] = [];
  for (const [question, answer] of QUESTIONS) {
    const from = Date.now();
    try {
      const pages = await ask(question);
      times.push(Date.now() - from);
      if (pages.slice(0, 5).some((page) => answer.test(page))) right += 1;
      else missed.push(question);
    } catch (error) {
      failed.push((error as Error).message.slice(0, 120));
      // A source that refuses is not asked again and again.
      if (failed.length >= 3 && !times.length) break;
    }
    await wait(gap);
  }
  times.sort((a, b) => a - b);
  console.log(`${name}: ${right}/${QUESTIONS.length} right in the first five, ${failed.length} failed, middle time ${times[times.length >> 1] ?? '-'} ms, slowest ${times.at(-1) ?? '-'} ms${missed.length ? `\n  missed: ${missed.join('; ')}` : ''}${failed.length ? `\n  said: ${[...new Set(failed)].join(' | ')}` : ''}`);
}));
