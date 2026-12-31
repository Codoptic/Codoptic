import { describe, expect, it } from 'vitest';
import { rankMcpTools } from '../mcp/toolRank';

const tools = [
  { name: 'mcp__neon__list_branches', description: 'Lists the branches of a project', server: 'neon' },
  { name: 'mcp__neon__list_slow_queries', description: 'Lists the slowest queries', server: 'neon' },
  { name: 'mcp__sentry__search_errors', description: 'Searches errors', server: 'sentry' },
  { name: 'mcp__docs__search', description: 'Searches the docs', server: 'docs' },
];
const apps = new Map([
  ['neon', { name: 'Neon', purpose: 'Manage Postgres projects, branches, migrations and SQL.' }],
  ['sentry', { name: 'Sentry', purpose: 'Search errors, look at performance and sort issues.' }],
]);
// The catalogue's words are the same ones the Plugins page shows; a tool never needs its app name in its own description.

describe('rankMcpTools: a plain request finds the tool', () => {
  it('finds the slow-query tool of the named app for "slow queries in neon"', () => {
    const ranked = rankMcpTools(tools, 'slow queries in neon', apps);
    expect(ranked[0]?.name).toBe('mcp__neon__list_slow_queries');
    expect(ranked.map((tool) => tool.name)).not.toContain('mcp__docs__search');
  });

  it('counts the purpose of the catalogue app, not only tool names', () => {
    const ranked = rankMcpTools(tools, 'postgres migrations', apps);
    expect(ranked.map((tool) => tool.name)).toContain('mcp__neon__list_branches');
  });

  it('matches plural and singular words alike', () => {
    expect(rankMcpTools(tools, 'query', apps)[0]?.name).toBe('mcp__neon__list_slow_queries');
  });

  it('returns nothing for a request with no words that match', () => {
    expect(rankMcpTools(tools, 'weather in paris', apps)).toEqual([]);
  });

  it('keeps the whole list for an empty query, in the order it came', () => {
    expect(rankMcpTools(tools, '', apps).map((tool) => tool.name)).toEqual(tools.map((tool) => tool.name));
  });
});
