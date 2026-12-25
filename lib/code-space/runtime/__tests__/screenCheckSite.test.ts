// @vitest-environment node
// Real browser and a real dev server: the fixture site has one good page, one page with a wide banner and one with a console error.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserController } from '../browserController';
import { TerminalRunner } from '../terminalRunner';
import { runScreenCheck } from '../screenCheck/runScreenCheck';
import { markPreExistingFailures } from '../validationBaseline';

const FIXTURE = fileURLToPath(new URL('../__fixtures__/screenSite', import.meta.url));
const CHANGED = ['index.html', 'good.html', 'wide.html', 'console.html'];
const PAGE_TIMEOUT_MS = 180_000;

let work: string;
let stateDir: string;
let previousStateDir: string | undefined;

beforeAll(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'screen-site-'));
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'screen-state-'));
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = stateDir;
  await fs.cp(FIXTURE, work, { recursive: true });
});

afterAll(async () => {
  if (previousStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousStateDir;
  await fs.rm(work, { recursive: true, force: true });
  await fs.rm(stateDir, { recursive: true, force: true });
});

describe('screen check on a real local site', () => {
  it('passes the good pages and reports the overflow and the console error with their width and text', async () => {
    const outcome = await runScreenCheck({
      root: work,
      runId: 'run:screen-site-a',
      changedPaths: CHANGED,
      browser: new BrowserController(),
      terminal: new TerminalRunner(),
      budgetMs: PAGE_TIMEOUT_MS,
    });
    expect(outcome.results.map((result) => [result.command, result.status])).toEqual([
      ['screen check /', 'passed'],
      ['screen check /console.html', 'failed'],
      ['screen check /good.html', 'passed'],
      ['screen check /wide.html', 'failed'],
    ]);
    const output = (route: string) => outcome.results.find((result) => result.command === `screen check ${route}`)!.output;
    expect(output('/')).toContain('No problems found at 1280px and 375px.');
    // The banner is 1600px wide and the body adds its 8px margin, so the page measures 1608px.
    expect(output('/wide.html')).toMatch(/FAILED \/wide\.html at 1280px: horizontal overflow: the page is 1608px wide on a 1280px screen\. Widest element: div#banner "Banner that is too wide for the screen" ends at 1608px/);
    expect(output('/wide.html')).toMatch(/FAILED \/wide\.html at 375px: horizontal overflow: the page is 1608px wide on a 375px screen/);
    expect(output('/console.html')).toContain('FAILED /console.html at 1280px: console error: Checkout widget failed to load');
    // The favicon request is a 404 on every page; it is not the page's own failure.
    expect(outcome.results.every((result) => !result.output.includes('favicon'))).toBe(true);
    expect(outcome.shots).toHaveLength(8);
    for (const shot of outcome.shots) expect((await fs.stat(shot.path)).size).toBeGreaterThan(0);
    expect(outcome.shots.filter((shot) => shot.failed).map((shot) => `${shot.route}@${shot.width}`).sort()).toEqual([
      '/console.html@1280',
      '/console.html@375',
      '/wide.html@1280',
      '/wide.html@375',
    ]);
  }, PAGE_TIMEOUT_MS);

  it('marks the overflow the change did not cause as pre-existing, and keeps the console error the change added', async () => {
    const wideText = await fs.readFile(path.join(work, 'wide.html'), 'utf8');
    const consoleText = await fs.readFile(path.join(work, 'console.html'), 'utf8');
    // Before the change the console page had no script, and the wide page was already wide.
    const beforeConsole = consoleText.replace(/<script>[\s\S]*?<\/script>/, '');
    const ledger = new Map([
      ['wide.html', { beforeContent: wideText, afterContent: wideText, deleted: false, existedBefore: true }],
      ['console.html', { beforeContent: beforeConsole, afterContent: consoleText, deleted: false, existedBefore: true }],
    ]);
    const browser = new BrowserController();
    const shown: string[] = [];
    const outcome = await runScreenCheck({
      root: work,
      runId: 'run:screen-site-b',
      changedPaths: ['wide.html', 'console.html'],
      browser,
      terminal: new TerminalRunner(),
      budgetMs: PAGE_TIMEOUT_MS,
      onScreenshot: (shot) => {
        shown.push(`${shot.route}@${shot.width}`);
      },
    });
    const firstPass = shown.length;
    const results = await markPreExistingFailures({
      root: work,
      results: outcome.results,
      commands: outcome.commands,
      ledger,
      cache: new Map(),
      runCommand: outcome.rerun,
    });
    // The before-change re-runs take their own pictures, which are not shown as this run's evidence.
    expect(firstPass).toBe(4);
    expect(shown).toHaveLength(4);
    const wide = results.find((result) => result.command === 'screen check /wide.html')!;
    const consoleCheck = results.find((result) => result.command === 'screen check /console.html')!;
    expect(wide).toMatchObject({ status: 'skipped', preExisting: true });
    expect(consoleCheck.status).toBe('failed');
    expect(consoleCheck.preExisting).toBeUndefined();
    expect(consoleCheck.output).toContain('console error: Checkout widget failed to load');
  }, PAGE_TIMEOUT_MS);

  it('reports a project whose server will not start as not checked, with the reason, and does not fail the run', async () => {
    const broken = await fs.mkdtemp(path.join(os.tmpdir(), 'screen-broken-'));
    try {
      await fs.cp(FIXTURE, broken, { recursive: true });
      await fs.writeFile(path.join(broken, 'package.json'), JSON.stringify({ scripts: { dev: 'node broken.js' } }));
      await fs.writeFile(path.join(broken, 'broken.js'), "console.error('Error: listen EADDRINUSE: address already in use'); process.exit(1);");
      const outcome = await runScreenCheck({ root: broken, runId: 'run:screen-site-d', changedPaths: ['index.html'], browser: new BrowserController(), terminal: new TerminalRunner(), budgetMs: PAGE_TIMEOUT_MS });
      expect(outcome.results).toHaveLength(1);
      expect(outcome.results[0]).toMatchObject({ command: 'screen check /', status: 'skipped' });
      expect(outcome.results[0]!.output).toContain('Not checked:');
      expect(outcome.results[0]!.output).toContain('EADDRINUSE');
      expect(outcome.shots).toEqual([]);
    } finally {
      await fs.rm(broken, { recursive: true, force: true });
    }
  }, PAGE_TIMEOUT_MS);

  it('reports a project with no server script as not checked, and never runs a browser', async () => {
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), 'screen-plain-'));
    try {
      await fs.writeFile(path.join(plain, 'index.html'), '<h1>Plain</h1>');
      await fs.writeFile(path.join(plain, 'package.json'), JSON.stringify({ scripts: { build: 'echo built' } }));
      const outcome = await runScreenCheck({ root: plain, runId: 'run:screen-site-e', changedPaths: ['index.html'], browser: new BrowserController(), terminal: new TerminalRunner(), budgetMs: PAGE_TIMEOUT_MS });
      expect(outcome.results).toMatchObject([{ command: 'screen check', status: 'skipped' }]);
      expect(outcome.results[0]!.output).toContain('no dev, preview or start script');
      expect(outcome.shots).toEqual([]);
    } finally {
      await fs.rm(plain, { recursive: true, force: true });
    }
  }, PAGE_TIMEOUT_MS);
});
