import type { AgentArtifact } from '@/lib/code-space/agent/artifacts';
import type { BrowserConsoleEntry, BrowserController } from '../browserController';
import type { TerminalCommand } from '../terminalPolicy';
import type { TerminalRunner } from '../terminalRunner';
import type { ValidationRunResult } from '../validationRunner';
import { DEV_SERVER_READY_MS, findDevCommand, startDevServer } from './devServer';
import { consoleLinesToShow, findingsFor, LAYOUT_SCRIPT, SETTLE_SCRIPT, type LayoutFacts } from './pageFacts';
import { webTargetsFor } from './webTargets';

/**
 * Opens the pages a change reaches in a browser, at a desktop and a phone width, and records what they show. Each page
 * gets findings a person can act on (URL, width, element, measurement). A check that cannot run is reported as not checked
 * and never fails the run. Everything started here is stopped before this returns.
 */

export const SCREEN_WIDTHS = [1280, 375];
/** The whole browser pass for one run. Pages not reached in time are reported as not checked. */
export const SCREEN_CHECK_BUDGET_MS = 180_000;
const SCREEN_HEIGHT = 800;
export const SCREEN_COMMAND = 'screen check';

export interface ScreenShot {
  artifact: AgentArtifact;
  /** The picture file on disk, so it can be read for description. */
  path: string;
  route: string;
  width: number;
  url: string;
  title: string;
  failed: boolean;
}

export interface ScreenCheckInput {
  root: string;
  runId: string;
  changedPaths: string[];
  browser: BrowserController;
  terminal: TerminalRunner;
  signal?: AbortSignal;
  budgetMs?: number;
  onScreenshot?: (shot: ScreenShot) => Promise<void> | void;
  onConsole?: (sessionId: string, lines: BrowserConsoleEntry[]) => Promise<void> | void;
}

export interface ScreenCheckOutcome {
  /** One result per checked page, in the same shape as the other validation results. */
  results: ValidationRunResult[];
  /** The command each checked page runs under, for the before-change comparison. */
  commands: TerminalCommand[];
  /** Checks one page again on the files as they are now. */
  rerun: (command: TerminalCommand) => Promise<ValidationRunResult | undefined>;
  shots: ScreenShot[];
}

type WidthOutcome =
  | { kind: 'checked'; width: number; findings: string[]; layoutMeasured: boolean; shot?: ScreenShot }
  | { kind: 'skipped'; width: number; reason: string };

export function screenCommand(route: string): TerminalCommand {
  return { kind: 'e2e', command: SCREEN_COMMAND, args: [route], reason: 'Browser check of a page the change reaches.' };
}

export async function runScreenCheck(input: ScreenCheckInput): Promise<ScreenCheckOutcome> {
  const budget = input.budgetMs ?? SCREEN_CHECK_BUDGET_MS;
  const targets = await webTargetsFor(input.root, input.changedPaths);
  const empty: ScreenCheckOutcome = { results: [], commands: [], shots: [], rerun: async () => undefined };
  if (!targets) return empty;

  const dev = await findDevCommand(input.root);
  if (!dev) {
    const note = `Not checked: ${targets.reason}, but the project has no dev, preview or start script to serve it.`;
    return { ...empty, results: [notChecked(SCREEN_COMMAND, note)] };
  }

  const check = (routes: string[]) => checkRoutes(input, dev, routes, Date.now() + budget);
  const { results, shots } = await check(targets.routes);
  return {
    results,
    commands: targets.routes.map(screenCommand),
    shots,
    // A re-run is the page before the change: its screenshots and console lines are not evidence of this run.
    rerun: async (command) => {
      const quiet = { ...input, onScreenshot: undefined, onConsole: undefined };
      const run = await checkRoutes(quiet, dev, [command.args[0] ?? '/'], Date.now() + budget);
      return run.results[0];
    },
  };
}

async function checkRoutes(
  input: ScreenCheckInput,
  dev: TerminalCommand,
  routes: string[],
  deadline: number,
): Promise<{ results: ValidationRunResult[]; shots: ScreenShot[] }> {
  const server = await startDevServer({ terminal: input.terminal, root: input.root, command: dev, signal: input.signal, readyMs: DEV_SERVER_READY_MS });
  if (!server.ok) {
    return { results: routes.map((route) => notChecked(`${SCREEN_COMMAND} ${route}`, `Not checked: ${server.reason}.`)), shots: [] };
  }
  const results: ValidationRunResult[] = [];
  const shots: ScreenShot[] = [];
  try {
    for (const route of routes) {
      const widths: WidthOutcome[] = [];
      for (const width of SCREEN_WIDTHS) {
        if (input.signal?.aborted) widths.push({ kind: 'skipped', width, reason: 'the run was stopped' });
        else if (Date.now() > deadline) widths.push({ kind: 'skipped', width, reason: 'the time for browser checks ran out' });
        else widths.push(await checkPage({ input, origin: server.origin, route, width }));
      }
      for (const outcome of widths) if (outcome.kind === 'checked' && outcome.shot) shots.push(outcome.shot);
      results.push(routeResult(route, widths));
    }
  } finally {
    await server.stop();
  }
  return { results, shots };
}

async function checkPage(args: { input: ScreenCheckInput; origin: string; route: string; width: number }): Promise<WidthOutcome> {
  const { input, origin, route, width } = args;
  const url = `${origin}${route}`;
  let sessionId: string | undefined;
  try {
    const session = await input.browser.open({
      root: input.root,
      runId: input.runId,
      url,
      viewport: { width, height: SCREEN_HEIGHT },
      capture: false,
    });
    sessionId = session.sessionId;
    // A page that is still changing when it is measured gives numbers that depend on timing.
    await input.browser.probe(sessionId, SETTLE_SCRIPT).catch(() => undefined);
    const layout = (await input.browser.probe(sessionId, LAYOUT_SCRIPT).catch(() => null)) as LayoutFacts | null;
    const diagnostics = input.browser.diagnostics(sessionId);
    if (!diagnostics) return { kind: 'skipped', width, reason: 'the browser session ended early' };
    const findings = findingsFor({ route, width, origin, diagnostics, layout });

    const label = `screen-${route.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'home'}-${width}`;
    const snapshot = await input.browser.screenshot(input.root, input.runId, sessionId, label);
    const consoleLines = consoleLinesToShow(diagnostics.consoleEntries);
    if (consoleLines.length) await input.onConsole?.(sessionId, consoleLines);

    let shot: ScreenShot | undefined;
    if (snapshot?.screenshotArtifact && snapshot.screenshotPath) {
      shot = {
        artifact: snapshot.screenshotArtifact,
        path: snapshot.screenshotPath,
        route,
        width,
        url,
        title: snapshot.title,
        failed: findings.length > 0,
      };
      await input.onScreenshot?.(shot);
    }
    return { kind: 'checked', width, findings, layoutMeasured: layout !== null, shot };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: 'skipped', width, reason: `the page did not load (${message.replace(/\s+/g, ' ').trim().slice(0, 200)})` };
  } finally {
    if (sessionId) await input.browser.close(sessionId);
  }
}

function routeResult(route: string, widths: WidthOutcome[]): ValidationRunResult {
  const command = `${SCREEN_COMMAND} ${route}`;
  const checked = widths.filter((outcome): outcome is Extract<WidthOutcome, { kind: 'checked' }> => outcome.kind === 'checked');
  const skipped = widths.filter((outcome): outcome is Extract<WidthOutcome, { kind: 'skipped' }> => outcome.kind === 'skipped');
  const notes = [
    ...skipped.map((outcome) => `Not checked at ${outcome.width}px: ${outcome.reason}.`),
    ...checked.filter((outcome) => !outcome.layoutMeasured).map((outcome) => `Layout not measured at ${outcome.width}px, so overflow and control checks did not run.`),
  ];
  if (!checked.length) return { command, kind: 'e2e', status: 'skipped', output: notes.join('\n') || `Not checked: ${route}.`, durationMs: 0 };
  const started = Date.now();
  const findings = checked.flatMap((outcome) => outcome.findings);
  const widthsText = checked.map((outcome) => `${outcome.width}px`).join(' and ');
  const lines = [
    `Checked ${route} at ${widthsText}.`,
    ...(findings.length ? findings : [`No problems found at ${widthsText}.`]),
    ...notes,
  ];
  return { command, kind: 'e2e', status: findings.length ? 'failed' : 'passed', output: lines.join('\n'), durationMs: Date.now() - started };
}

function notChecked(command: string, output: string): ValidationRunResult {
  return { command, kind: 'e2e', status: 'skipped', output, durationMs: 0 };
}
