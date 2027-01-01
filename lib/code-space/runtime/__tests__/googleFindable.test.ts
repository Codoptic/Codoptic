/**
 * V5_E point 1: the coding agent must find its Google tools for a plain request. Three causes were found on the real run's record
 * (1 January 2027 and 2 January 2027): the prompt named no Google (the built-in server is not a Plugins-page app, so "Connected apps"
 * left it out), the prompt told the model to use tool_search while tool_search was not offered, and the model searched the
 * repository for "sheet" instead of its tools.
 */
import { describe, expect, it } from 'vitest';
import { googleTools } from '@/lib/tic/connectors/google';
import { CATALOGUE } from '@/lib/plugins/catalogue';
import { catalogueWords, rankMcpTools } from '../mcp/toolRank';
import { connectedAppsLine, builtinLine } from '../mcp/connectedLine';
import { requestedMcpNames, withToolSearch } from '../mcp/loadout';
import type { BuiltinServerSpec } from '../mcp/configFile';

const googleSpec = (apps: string[]): BuiltinServerSpec => ({
  transport: 'builtin',
  builtin: 'google',
  apps,
  name: 'codoptic-google',
  scope: 'user',
  timeoutMs: 60_000,
  timeoutDefaulted: true,
});

const ALL_APPS = ['gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'files'];

describe('the prompt names Google when Google is on for Code', () => {
  it('names Google and its apps in plain words, and says how to find their tools', () => {
    const line = connectedAppsLine(['Neon'], [googleSpec(['gmail', 'calendar', 'drive', 'sheets', 'slides'])]);
    expect(line).toContain('Connected apps: Neon, Google (Gmail, Google Calendar, Drive, Sheets, Slides). Find their tools with tool_search.');
    // Files is not switched on here, so the line also names that switch.
    expect(line).toContain('Making and changing Google files is off');
  });

  it('names Google alone when no Plugins-page app is connected', () => {
    expect(connectedAppsLine([], [googleSpec(['sheets'])])).toContain('Connected apps: Google (Sheets).');
  });

  it('says nothing about Google when Google is off for Code (no built-in server), so a repository with no Google is not taken for one', () => {
    expect(connectedAppsLine([], [])).toBe('');
    expect(connectedAppsLine(['Neon'], [])).toBe('Connected apps: Neon. Find their tools with tool_search.');
  });

  it('says plainly how to turn on making files when that switch is off, and where it is', () => {
    expect(builtinLine(googleSpec(['sheets', 'slides']))).toContain('Making and changing Google files is off');
    expect(builtinLine(googleSpec(['sheets', 'slides']))).toContain('Make and edit files');
    expect(builtinLine(googleSpec(['sheets', 'files']))).not.toContain('is off');
  });
});

describe('tool_search is offered whenever some MCP tool is deferred', () => {
  it('adds tool_search when a deferred tool is listed by name, so the prompt’s instruction can be followed', () => {
    expect(withToolSearch(new Set(['read_file']), ['mcp__codoptic-google__sheets_read']).has('tool_search')).toBe(true);
  });

  it('leaves it out when nothing is deferred', () => {
    expect(withToolSearch(new Set(['read_file']), []).has('tool_search')).toBe(false);
  });
});

describe('a plain request finds the real Google tool', () => {
  const tools = googleTools(true, {}, Object.fromEntries(ALL_APPS.map((app) => [app, true])) as Record<string, boolean>).map((tool) => ({
    name: `mcp__codoptic-google__${tool.spec.name}`,
    description: tool.spec.description,
  }));
  const apps = catalogueWords(CATALOGUE);
  const names = (query: string) => rankMcpTools(tools, query, apps).slice(0, 3).map((tool) => tool.name);

  it('finds the Sheets write tool for "add these rows to my Google Sheet"', () => {
    expect(names('add these rows to my Google Sheet sheet-s1: Ann, 1200 and Ben, 300')).toEqual(
      expect.arrayContaining(['mcp__codoptic-google__write_sheet_cells']),
    );
  });

  it('finds the slides tool for "make a Google slide deck called Q1 Plan"', () => {
    expect(names('make a Google slide deck called Q1 Plan')).toContain('mcp__codoptic-google__make_slides');
  });
});

describe('the tools a request names are offered from the start', () => {
  const tools = googleTools(true, {}, Object.fromEntries(ALL_APPS.map((app) => [app, true])) as Record<string, boolean>).map((tool) => ({
    name: `mcp__codoptic-google__${tool.spec.name}`,
    description: tool.spec.description,
  }));
  const apps = catalogueWords(CATALOGUE);

  it('offers the Sheets write tool for "add these rows to my Google Sheet"', () => {
    expect(requestedMcpNames(tools, 'add these rows to my Google Sheet sheet-s1: Ann, 1200 and Ben, 300', apps)).toContain('mcp__codoptic-google__write_sheet_cells');
  });

  it('offers the slides tool for "make a Google slide deck called Q1 Plan"', () => {
    expect(requestedMcpNames(tools, 'make a Google slide deck called Q1 Plan', apps)).toContain('mcp__codoptic-google__make_slides');
  });

  it('offers the Drive tools for "permanently delete the Drive file Plan", which has no delete tool here', () => {
    const named = requestedMcpNames(tools, 'permanently delete the Drive file Plan', apps);
    expect(named.some((name) => name.startsWith('mcp__codoptic-google__drive_'))).toBe(true);
    expect(named.some((name) => /delete/.test(name))).toBe(false);
  });

  it('offers none for a repository request with no Google, even with words like "sheet" in it', () => {
    expect(requestedMcpNames([], 'add these rows to my Google Sheet', apps)).toEqual([]);
    const neon = [{ name: 'mcp__neon__list_branches', description: 'Lists the branches of a project' }];
    expect(requestedMcpNames(neon, 'fix the login page', new Map([['neon', { name: 'Neon', purpose: 'Postgres projects.' }]]))).toEqual([]);
  });

  it('offers none for ordinary coding requests that share a word with a tool, while Google is on', () => {
    for (const request of ['write the docs for the API', 'update docs/setup.md', 'add a slides component to the landing page', 'the sheet component overlaps the header, fix it', 'Sheet component overlaps the header', 'draft a README',
      'read the events table and add an index', 'replace the text on the button', 'why does the drive letter parsing fail on Windows', 'Drive the tests from one script', 'make the cells in the table sortable', 'style sheets are not loaded in production', 'fix the calendar page']) {
      expect(requestedMcpNames(tools, request, apps), request).toEqual([]);
    }
    const stripe = [{ name: 'mcp__stripe__create_refund', description: 'Refunds a payment' }];
    const named = new Map([['stripe', { name: 'Stripe', purpose: 'Payments.' }]]);
    expect(requestedMcpNames(stripe, 'add a stripe to the table rows', named)).toEqual([]);
    expect(requestedMcpNames(stripe, 'refund the last payment in Stripe', named)).toEqual(['mcp__stripe__create_refund']);
  });

  it('offers nothing for an empty request', () => {
    expect(requestedMcpNames(tools, '', apps)).toEqual([]);
  });
});
