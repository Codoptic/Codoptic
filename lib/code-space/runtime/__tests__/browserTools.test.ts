import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import type { BrowserSessionSnapshot } from '../browserController';
import { PermissionManager } from '../permissionManager';
import type { RuntimeToolDefinition, ToolRegistry } from '../toolRegistry';
import type { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../tools/context';
import type { ToolHost } from '../tools/host';
import {
  browserClick,
  browserClose,
  browserConsole,
  browserEval,
  browserOpen,
  browserScreenshot,
  browserScroll,
  browserType,
  formatBrowserDiagnostics,
} from '../tools/browserTools';

// Playwright never launches: every controller method is a hoisted mock.
const ctrl = vi.hoisted(() => ({
  open: vi.fn(),
  click: vi.fn(),
  type: vi.fn(),
  scroll: vi.fn(),
  screenshot: vi.fn(),
  eval: vi.fn(),
  console: vi.fn(),
  takeNewConsole: vi.fn(),
  close: vi.fn(),
}));

vi.mock('../browserController', () => ({
  BrowserController: class {
    open = ctrl.open;
    click = ctrl.click;
    type = ctrl.type;
    scroll = ctrl.scroll;
    screenshot = ctrl.screenshot;
    eval = ctrl.eval;
    console = ctrl.console;
    takeNewConsole = ctrl.takeNewConsole;
    close = ctrl.close;
  },
}));

const SESSION = 'browser:run-1:abc:xyz';
const permission = new PermissionManager();

// Mirrors toolRegistry.ts: every browser_* tool is registered as medium risk, approval_required.
function makeHost(): ToolHost {
  return {
    registry: {} as ToolRegistry,
    freeRouterHost: {} as ToolHost['freeRouterHost'],
    decide: (name: string, autonomy: AutonomyLevel) =>
      permission.decide({ name, riskLevel: 'medium', permission: 'approval_required' } as RuntimeToolDefinition, autonomy),
    // The executor parks the call and resolves it when the user decides; a rejected or pending call returns
    // an error result. A null result would mean "approved and run", which these tests must not assume.
    parkApproval: async (_call: ToolCall, _ctx: CodeAgentContext, name: string) => ({
      content: `${name} is waiting for the user's approval.`,
      isError: true,
    }),
  };
}

let emitted: Array<{ type: string; payload: unknown }>;

function makeCtx(autonomy: AutonomyLevel = 'auto_safe_tools'): CodeAgentContext {
  return {
    root: '/work/project',
    runId: 'run-1',
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy,
    emit: () => {},
    emitRuntime: async (type: string, payload: unknown) => {
      emitted.push({ type, payload });
    },
    ledger: new Map<string, LedgerEntry>(),
    proposedFiles: new Set<string>(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set<string>(),
    artifacts: new Map(),
    checkpoints: [],
    registry: {} as ToolRegistry,
    permission,
    terminal: {} as TerminalRunner,
  } as CodeAgentContext;
}

function call(name: string, input: Record<string, unknown>): ToolCall {
  return { id: `${name}-1`, name, input };
}

function snapshot(overrides: Partial<BrowserSessionSnapshot> = {}): BrowserSessionSnapshot {
  return {
    sessionId: SESSION,
    url: 'https://example.com/',
    title: 'Example',
    consoleMessages: [],
    networkErrors: [],
    ...overrides,
  };
}

beforeEach(() => {
  emitted = [];
  for (const fn of Object.values(ctrl)) fn.mockReset();
  ctrl.open.mockResolvedValue(snapshot());
  ctrl.click.mockResolvedValue(snapshot());
  ctrl.type.mockResolvedValue(snapshot());
  ctrl.scroll.mockResolvedValue(snapshot());
  ctrl.screenshot.mockResolvedValue(snapshot());
  ctrl.eval.mockResolvedValue('"42"');
  ctrl.console.mockReturnValue({ consoleMessages: [], networkErrors: [] });
  ctrl.takeNewConsole.mockReturnValue([]);
  ctrl.close.mockResolvedValue(true);
});

describe('formatBrowserDiagnostics', () => {
  it('reports totals and only the last 10 of each list', () => {
    const consoleMessages = Array.from({ length: 12 }, (_, i) => `c${i}`);
    const networkErrors = ['GET /a failed'];

    const text = formatBrowserDiagnostics(consoleMessages, networkErrors);

    expect(text).toContain('consoleMessages: 12');
    expect(text).not.toContain('console: c1\n');
    expect(text).toContain('console: c2');
    expect(text).toContain('console: c11');
    expect(text).toContain('networkErrors: 1');
    expect(text).toContain('network: GET /a failed');
  });
});

describe('autonomy gating', () => {
  it('refuses browser_open under approval_required autonomy without touching the controller', async () => {
    const result = await browserOpen(makeHost(), call('browser_open', { url: 'https://example.com' }), makeCtx('approval_required'));

    expect(result.isError).toBe(true);
    expect(result.content).toContain("browser_open is waiting for the user's approval");
    expect(ctrl.open).not.toHaveBeenCalled();
  });

  it('lets medium-risk browser_open run under auto_safe_tools (current policy)', async () => {
    const result = await browserOpen(makeHost(), call('browser_open', { url: 'https://example.com' }), makeCtx('auto_safe_tools'));

    expect(result.isError).toBeUndefined();
    expect(ctrl.open).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['browser_click', (ctx: CodeAgentContext) => browserClick(makeHost(), call('browser_click', { sessionId: SESSION, selector: 'a' }), ctx), ctrl.click],
    ['browser_type', (ctx: CodeAgentContext) => browserType(makeHost(), call('browser_type', { sessionId: SESSION, selector: 'a', text: 'x' }), ctx), ctrl.type],
    ['browser_scroll', (ctx: CodeAgentContext) => browserScroll(makeHost(), call('browser_scroll', { sessionId: SESSION }), ctx), ctrl.scroll],
    ['browser_screenshot', (ctx: CodeAgentContext) => browserScreenshot(makeHost(), call('browser_screenshot', { sessionId: SESSION }), ctx), ctrl.screenshot],
    ['browser_eval', (ctx: CodeAgentContext) => browserEval(makeHost(), call('browser_eval', { sessionId: SESSION, expression: '1' }), ctx), ctrl.eval],
  ])('refuses %s under approval_required autonomy', async (name, run, method) => {
    const result = await run(makeCtx('approval_required'));

    expect(result.isError).toBe(true);
    expect(result.content).toContain(`${name} is waiting for the user's approval`);
    expect(method).not.toHaveBeenCalled();
  });

  it('does not gate read-only browser_console or browser_close (documents current behaviour)', async () => {
    ctrl.console.mockReturnValue({ consoleMessages: ['[log] hi'], networkErrors: [] });

    const consoleResult = await browserConsole(makeHost(), call('browser_console', { sessionId: SESSION }), makeCtx('approval_required'));
    const closeResult = await browserClose(makeHost(), call('browser_close', { sessionId: SESSION }), makeCtx('approval_required'));

    expect(consoleResult.isError).toBeUndefined();
    expect(closeResult.isError).toBeUndefined();
  });
});

describe('browserOpen input validation', () => {
  it('requires a url and reports a recoverable error when it is missing', async () => {
    const result = await browserOpen(makeHost(), call('browser_open', {}), makeCtx());

    expect(result).toEqual({ content: 'browser_open requires url.', isError: true, recoverable: true });
    expect(ctrl.open).not.toHaveBeenCalled();
  });

  it('treats an empty url as missing', async () => {
    const result = await browserOpen(makeHost(), call('browser_open', { url: '' }), makeCtx());

    expect(result.isError).toBe(true);
    expect(ctrl.open).not.toHaveBeenCalled();
  });

  it('names browser_preview_check in its error when that is the tool called', async () => {
    const result = await browserOpen(makeHost(), call('browser_preview_check', { scenario: 's' }), makeCtx());

    expect(result.content).toBe('browser_preview_check requires url.');
  });

  it('passes an https url through with the default 1440x1000 viewport and emits the start event', async () => {
    await browserOpen(makeHost(), call('browser_open', { url: 'https://example.com/app' }), makeCtx());

    expect(ctrl.open).toHaveBeenCalledWith({
      root: '/work/project',
      runId: 'run-1',
      url: 'https://example.com/app',
      viewport: { width: 1440, height: 1000 },
    });
    expect(emitted[0]).toEqual({
      type: 'browser.preview.started',
      payload: { url: 'https://example.com/app', scenario: '' },
    });
  });

  it('uses supplied width and height for the viewport', async () => {
    await browserOpen(makeHost(), call('browser_open', { url: 'https://example.com', width: 800, height: 600 }), makeCtx());

    expect(ctrl.open.mock.calls[0]?.[0]).toMatchObject({ viewport: { width: 800, height: 600 } });
  });

  // browser_open only accepts plain http(s); file:, javascript: and metadata hosts are refused before launch.
  it('refuses file: URLs before they reach the browser', async () => {
    const result = await browserOpen(makeHost(), call('browser_open', { url: 'file:///etc/passwd' }), makeCtx('auto_safe_tools'));

    expect(result.isError).toBe(true);
    expect(ctrl.open).not.toHaveBeenCalled();
  });

  it('refuses javascript: URLs before they reach the browser', async () => {
    const result = await browserOpen(makeHost(), call('browser_open', { url: 'javascript:alert(1)' }), makeCtx('auto_safe_tools'));

    expect(result.isError).toBe(true);
    expect(ctrl.open).not.toHaveBeenCalled();
  });

  it('refuses link-local metadata addresses even under full access', async () => {
    const result = await browserOpen(
      makeHost(),
      call('browser_open', { url: 'http://169.254.169.254/latest/meta-data/' }),
      makeCtx('full_access_local'),
    );

    expect(result.isError).toBe(true);
    expect(ctrl.open).not.toHaveBeenCalled();
  });

  it('still opens a loopback dev server', async () => {
    const result = await browserOpen(makeHost(), call('browser_open', { url: 'http://localhost:3000/' }), makeCtx('auto_safe_tools'));

    expect(result.isError).toBeFalsy();
    expect(ctrl.open).toHaveBeenCalled();
  });
});

describe('browserOpen output shape', () => {
  it('returns a text snapshot with session id, title, url and diagnostics', async () => {
    ctrl.open.mockResolvedValue(snapshot({ consoleMessages: ['[error] boom'], networkErrors: ['GET /x failed'] }));

    const result = await browserOpen(makeHost(), call('browser_open', { url: 'https://example.com' }), makeCtx());

    expect(result.isError).toBeUndefined();
    expect(result.content).toContain(`browserSessionId: ${SESSION}`);
    expect(result.content).toContain('title: Example');
    expect(result.content).toContain('url: https://example.com/');
    expect(result.content).toContain('console: [error] boom');
    expect(result.content).toContain('network: GET /x failed');
    expect(result.content).not.toContain('screenshotArtifactId');
  });

  it('shows (untitled) when the page has no title', async () => {
    ctrl.open.mockResolvedValue(snapshot({ title: '' }));

    const result = await browserOpen(makeHost(), call('browser_open', { url: 'https://example.com' }), makeCtx());

    expect(result.content).toContain('title: (untitled)');
  });

  it('registers the screenshot artifact and emits a screenshot event when one is captured', async () => {
    const artifact = { artifactId: 'art-1', kind: 'browser_screenshot', path: '/work/project/.agent/x.png' };
    ctrl.open.mockResolvedValue(snapshot({ screenshotArtifact: artifact as never }));
    const ctx = makeCtx();

    const result = await browserOpen(makeHost(), call('browser_open', { url: 'https://example.com' }), ctx);

    expect(ctx.artifacts.get('art-1')).toBe(artifact);
    expect(result.content).toContain('screenshotArtifactId: art-1');
    expect(emitted.map((event) => event.type)).toEqual(['browser.preview.started', 'browser.screenshot.created']);
  });

  it('lets a controller failure propagate to the caller (executor maps it, not this module)', async () => {
    ctrl.open.mockRejectedValue(new Error('net::ERR_NAME_NOT_RESOLVED'));

    await expect(
      browserOpen(makeHost(), call('browser_open', { url: 'https://nope.invalid' }), makeCtx()),
    ).rejects.toThrow('net::ERR_NAME_NOT_RESOLVED');
    expect(emitted[0]?.type).toBe('browser.preview.started');
  });
});

describe('session-based tools', () => {
  it('browser_click forwards sessionId and selector and returns a snapshot', async () => {
    const result = await browserClick(makeHost(), call('browser_click', { sessionId: SESSION, selector: '#go' }), makeCtx());

    expect(ctrl.click).toHaveBeenCalledWith(SESSION, '#go');
    expect(result.content).toContain(`browserSessionId: ${SESSION}`);
  });

  it('browser_type forwards selector and text', async () => {
    await browserType(makeHost(), call('browser_type', { sessionId: SESSION, selector: 'input', text: 'hello' }), makeCtx());

    expect(ctrl.type).toHaveBeenCalledWith(SESSION, 'input', 'hello');
  });

  it('browser_scroll defaults to x=0, y=600 when omitted', async () => {
    await browserScroll(makeHost(), call('browser_scroll', { sessionId: SESSION }), makeCtx());

    expect(ctrl.scroll).toHaveBeenCalledWith(SESSION, 0, 600);
  });

  it('browser_scroll honours an explicit y of 0', async () => {
    await browserScroll(makeHost(), call('browser_scroll', { sessionId: SESSION, x: 0, y: 0 }), makeCtx());

    expect(ctrl.scroll).toHaveBeenCalledWith(SESSION, 0, 0);
  });

  it('browser_screenshot defaults the label and passes the run folder', async () => {
    await browserScreenshot(makeHost(), call('browser_screenshot', { sessionId: SESSION }), makeCtx());

    expect(ctrl.screenshot).toHaveBeenCalledWith('/work/project', 'run-1', SESSION, 'screenshot');
  });

  it('browser_eval returns the controller output as content', async () => {
    const result = await browserEval(makeHost(), call('browser_eval', { sessionId: SESSION, expression: '21*2' }), makeCtx());

    expect(ctrl.eval).toHaveBeenCalledWith(SESSION, '21*2');
    expect(result).toEqual({ content: '"42"' });
  });

  it('reports an unknown session as a recoverable error for every session tool', async () => {
    ctrl.click.mockResolvedValue(null);
    ctrl.screenshot.mockResolvedValue(null);
    ctrl.eval.mockResolvedValue(null);
    ctrl.console.mockReturnValue(null);
    ctrl.close.mockResolvedValue(false);

    const results = [
      await browserClick(makeHost(), call('browser_click', { sessionId: 'missing', selector: 'a' }), makeCtx()),
      await browserScreenshot(makeHost(), call('browser_screenshot', { sessionId: 'missing' }), makeCtx()),
      await browserEval(makeHost(), call('browser_eval', { sessionId: 'missing', expression: '1' }), makeCtx()),
      await browserConsole(makeHost(), call('browser_console', { sessionId: 'missing' }), makeCtx()),
      await browserClose(makeHost(), call('browser_close', { sessionId: 'missing' }), makeCtx()),
    ];

    for (const result of results) {
      expect(result).toEqual({ content: 'Unknown browser session: missing', isError: true, recoverable: true });
    }
  });

  it('propagates a controller exception (e.g. a click timeout) out of the tool', async () => {
    ctrl.click.mockRejectedValue(new Error('Timeout 10000ms exceeded'));

    await expect(
      browserClick(makeHost(), call('browser_click', { sessionId: SESSION, selector: '#missing' }), makeCtx()),
    ).rejects.toThrow('Timeout 10000ms exceeded');
  });
});

describe('browserConsole and browserClose', () => {
  it('emits the new console lines as one event with their levels, capped at 50, and the last 20 network entries', async () => {
    const consoleMessages = Array.from({ length: 25 }, (_, i) => `m${i}`);
    const networkErrors = Array.from({ length: 3 }, (_, i) => `n${i}`);
    ctrl.console.mockReturnValue({ consoleMessages, networkErrors });
    ctrl.takeNewConsole.mockReturnValue(Array.from({ length: 60 }, (_, i) => ({ level: 'log', text: `m${i}` })));

    const result = await browserConsole(makeHost(), call('browser_console', { sessionId: SESSION }), makeCtx());

    const consoleEvents = emitted.filter((event) => event.type === 'browser.console.message');
    const networkEvents = emitted.filter((event) => event.type === 'browser.network.error');
    expect(consoleEvents).toHaveLength(1);
    const payload = consoleEvents[0]?.payload as { messages: Array<{ level: string; text: string }>; omitted: number };
    expect(payload.messages).toHaveLength(50);
    expect(payload.messages[0]).toEqual({ level: 'log', text: 'm10' });
    expect(payload.omitted).toBe(10);
    expect(networkEvents).toHaveLength(3);
    expect(result.content).toContain('consoleMessages: 25');
    expect(result.content).toContain('networkErrors: 3');
  });

  it('reports a successful close and an unknown close distinctly', async () => {
    const closed = await browserClose(makeHost(), call('browser_close', { sessionId: SESSION }), makeCtx());
    expect(closed).toEqual({ content: `Closed browser session ${SESSION}.` });

    ctrl.close.mockResolvedValue(false);
    const unknown = await browserClose(makeHost(), call('browser_close', { sessionId: 'nope' }), makeCtx());
    expect(unknown).toEqual({ content: 'Unknown browser session: nope', isError: true, recoverable: true });
  });
});
