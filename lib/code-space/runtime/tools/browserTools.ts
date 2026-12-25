import { BrowserController } from '../browserController';
import { type ToolCall } from '@/lib/agent/providers';
import { checkOutboundModelTarget } from '@/lib/security/outboundUrl';
import { isOwnServerUrl } from '@/lib/security/ownServer';
import { type AgentArtifact } from '@/lib/code-space/agent/artifacts';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { clip, str } from './shared';
import type { ToolHost } from './host';

export function formatBrowserDiagnostics(
  consoleMessages: string[],
  networkErrors: string[],
): string {
  return [
    `consoleMessages: ${consoleMessages.length}`,
    ...consoleMessages.slice(-10).map((message) => `console: ${message}`),
    `networkErrors: ${networkErrors.length}`,
    ...networkErrors.slice(-10).map((message) => `network: ${message}`),
  ].join('\n');
}

export function browser(host: ToolHost, ctx: CodeAgentContext): BrowserController {
  if (!ctx.browser) ctx.browser = new BrowserController();
  return ctx.browser;
}

/** The most console lines one event carries; a page that logs more says how many were left out. */
const CONSOLE_EVENT_LINES = 50;
/** One console line is shown in full up to this length; a page can log a whole object. */
const CONSOLE_LINE_CHARS = 500;

/**
 * Emit the console lines the page logged since the run last looked, as one event, so the run view can show them with
 * their levels. Each line is reported once. Page text is data: the event carries it as plain text, never as markup.
 */
async function reportNewConsole(host: ToolHost, ctx: CodeAgentContext, sessionId: string): Promise<void> {
  const fresh = browser(host, ctx).takeNewConsole(sessionId);
  if (!fresh?.length) return;
  const shown = fresh.slice(-CONSOLE_EVENT_LINES).map((entry) => ({ level: entry.level, text: entry.text.slice(0, CONSOLE_LINE_CHARS) }));
  await ctx.emitRuntime('browser.console.message', {
    sessionId,
    messages: shown,
    omitted: fresh.length - shown.length,
  });
}

/**
 * Gate a browser tool. A call that needs approval parks for the user's decision, as edit_file does; it used
 * to return an error and never park, so the user never saw the request (audit TL-7).
 */
export async function browserDecision(
  host: ToolHost,
  toolName: string,
  ctx: CodeAgentContext,
  call?: ToolCall,
): Promise<ToolExecutionResult | null> {
  const decision = host.decide(toolName, ctx.autonomy);
  if (decision.permission === 'blocked')
    return {
      content: `${toolName} is blocked under autonomy "${ctx.autonomy}". ${decision.reason}`,
      isError: true,
    };
  if (decision.permission === 'approval_required') {
    if (call) {
      const parked = await host.parkApproval(call, ctx, toolName, decision.reason);
      if (parked) return parked;
      return null;
    }
    return {
      refused: 'needs_approval',
      content: `${toolName} requires approval under autonomy "${ctx.autonomy}". ${decision.reason}`,
      isError: true,
    };
  }
  return null;
}

export async function browserOpen(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const toolName = call.name === 'browser_preview_check' ? 'browser_preview_check' : 'browser_open';
  const gated = await browserDecision(host, toolName, ctx, call);
  if (gated) return gated;
  const url = str(call.input.url);
  if (!url) return { content: `${toolName} requires url.`, isError: true, recoverable: true };
  // Only plain http(s) pages: file: would read local files into the screenshot and page text, javascript: runs
  // script, and link-local / cloud-metadata hosts are the usual SSRF target. Loopback stays for dev previews.
  const allowed = await checkOutboundModelTarget(url);
  if (!allowed.ok) return { content: `${toolName} refused ${url}: ${allowed.error}`, isError: true, recoverable: true };
  if (isOwnServerUrl(url)) return { content: `${toolName} refused ${url}: that is Codoptic itself, which the agent may not open. Preview the project on its own port.`, isError: true, recoverable: true };
  await ctx.emitRuntime('browser.preview.started', { url, scenario: str(call.input.scenario) });
  const snapshot = await browser(host, ctx).open({
    root: ctx.root,
    runId: ctx.runId,
    url,
    viewport: {
      width: Number(call.input.width) || 1440,
      height: Number(call.input.height) || 1000,
    },
  });
  if (snapshot.screenshotArtifact) {
    ctx.artifacts.set(snapshot.screenshotArtifact.artifactId, snapshot.screenshotArtifact);
    ctx.contextLedger?.addArtifact('browser', snapshot.screenshotArtifact);
    await ctx.emitRuntime('browser.screenshot.created', {
      artifact: snapshot.screenshotArtifact,
      url: snapshot.url,
      title: snapshot.title,
    });
  }
  await reportNewConsole(host, ctx, snapshot.sessionId);
  return { content: formatBrowserSnapshot(host, snapshot) };
}

export async function browserClick(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await browserDecision(host, 'browser_click', ctx, call);
  if (gated) return gated;
  const snapshot = await browser(host, ctx).click(
    str(call.input.sessionId),
    str(call.input.selector),
  );
  if (snapshot) await reportNewConsole(host, ctx, snapshot.sessionId);
  return snapshot
    ? { content: formatBrowserSnapshot(host, snapshot) }
    : {
        content: `Unknown browser session: ${str(call.input.sessionId)}`,
        isError: true,
        recoverable: true,
      };
}

export async function browserType(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await browserDecision(host, 'browser_type', ctx, call);
  if (gated) return gated;
  const snapshot = await browser(host, ctx).type(
    str(call.input.sessionId),
    str(call.input.selector),
    str(call.input.text),
  );
  if (snapshot) await reportNewConsole(host, ctx, snapshot.sessionId);
  return snapshot
    ? { content: formatBrowserSnapshot(host, snapshot) }
    : {
        content: `Unknown browser session: ${str(call.input.sessionId)}`,
        isError: true,
        recoverable: true,
      };
}

export async function browserScroll(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await browserDecision(host, 'browser_scroll', ctx, call);
  if (gated) return gated;
  const snapshot = await browser(host, ctx).scroll(
    str(call.input.sessionId),
    Number(call.input.x) || 0,
    call.input.y === undefined || call.input.y === null || call.input.y === '' || Number.isNaN(Number(call.input.y)) ? 600 : Number(call.input.y),
  );
  if (snapshot) await reportNewConsole(host, ctx, snapshot.sessionId);
  return snapshot
    ? { content: formatBrowserSnapshot(host, snapshot) }
    : {
        content: `Unknown browser session: ${str(call.input.sessionId)}`,
        isError: true,
        recoverable: true,
      };
}

export async function browserScreenshot(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await browserDecision(host, 'browser_screenshot', ctx, call);
  if (gated) return gated;
  const snapshot = await browser(host, ctx).screenshot(
    ctx.root,
    ctx.runId,
    str(call.input.sessionId),
    str(call.input.label) || 'screenshot',
  );
  if (!snapshot)
    return {
      content: `Unknown browser session: ${str(call.input.sessionId)}`,
      isError: true,
      recoverable: true,
    };
  if (snapshot.screenshotArtifact) {
    ctx.artifacts.set(snapshot.screenshotArtifact.artifactId, snapshot.screenshotArtifact);
    ctx.contextLedger?.addArtifact('browser', snapshot.screenshotArtifact);
    await ctx.emitRuntime('browser.screenshot.created', {
      artifact: snapshot.screenshotArtifact,
      url: snapshot.url,
      title: snapshot.title,
    });
  }
  await reportNewConsole(host, ctx, snapshot.sessionId);
  return { content: formatBrowserSnapshot(host, snapshot) };
}

export async function browserEval(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await browserDecision(host, 'browser_eval', ctx, call);
  if (gated) return gated;
  const output = await browser(host, ctx).eval(
    str(call.input.sessionId),
    str(call.input.expression),
  );
  return output == null
    ? {
        content: `Unknown browser session: ${str(call.input.sessionId)}`,
        isError: true,
        recoverable: true,
      }
    : { content: clip(output) };
}

export async function browserConsole(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const snapshot = browser(host, ctx).console(str(call.input.sessionId));
  if (!snapshot)
    return {
      content: `Unknown browser session: ${str(call.input.sessionId)}`,
      isError: true,
      recoverable: true,
    };
  await reportNewConsole(host, ctx, str(call.input.sessionId));
  for (const message of snapshot.networkErrors.slice(-20))
    await ctx.emitRuntime('browser.network.error', { message });
  return {
    content: clip(formatBrowserDiagnostics(snapshot.consoleMessages, snapshot.networkErrors)),
  };
}

export async function browserClose(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const ok = await browser(host, ctx).close(str(call.input.sessionId));
  return ok
    ? { content: `Closed browser session ${str(call.input.sessionId)}.` }
    : {
        content: `Unknown browser session: ${str(call.input.sessionId)}`,
        isError: true,
        recoverable: true,
      };
}

export function formatBrowserSnapshot(
  host: ToolHost,
  snapshot: {
    sessionId: string;
    url: string;
    title: string;
    consoleMessages: string[];
    networkErrors: string[];
    screenshotArtifact?: AgentArtifact;
  },
): string {
  return clip(
    [
      `browserSessionId: ${snapshot.sessionId}`,
      `title: ${snapshot.title || '(untitled)'}`,
      `url: ${snapshot.url}`,
      snapshot.screenshotArtifact
        ? `screenshotArtifactId: ${snapshot.screenshotArtifact.artifactId}`
        : '',
      formatBrowserDiagnostics(snapshot.consoleMessages, snapshot.networkErrors),
    ]
      .filter(Boolean)
      .join('\n'),
  );
}
