import { describe, expect, it, vi } from 'vitest';
import { BrowserController } from '../browserController';
import { browserConsole } from '../tools/browserTools';
import type { CodeAgentContext } from '../tools/context';
import type { ToolHost } from '../tools/host';

/** A controller with one fake session, so the console tool can be run without a real browser. */
function controllerWithConsole(lines: Array<[string, string]>) {
  const controller = new BrowserController();
  const sessions = (controller as unknown as { sessions: Map<string, unknown> }).sessions;
  sessions.set('s1', {
    id: 's1',
    consoleMessages: lines.map(([level, text]) => `[${level}] ${text}`),
    consoleEntries: lines.map(([level, text]) => ({ level, text })),
    consoleReported: 0,
    networkErrors: [],
    lastActiveAt: 0,
  });
  return controller;
}

describe('BrowserController.takeNewConsole', () => {
  it('returns each console line once, with its level', () => {
    const controller = controllerWithConsole([['error', 'boom'], ['log', 'hi']]);
    expect(controller.takeNewConsole('s1')).toEqual([
      { level: 'error', text: 'boom' },
      { level: 'log', text: 'hi' },
    ]);
    expect(controller.takeNewConsole('s1')).toEqual([]);
  });

  it('returns null for an unknown session', () => {
    expect(new BrowserController().takeNewConsole('nope')).toBeNull();
  });
});

describe('browser_console reports the lines to the run once', () => {
  it('emits one browser.console.message event with levels, then nothing new on the next call', async () => {
    const controller = controllerWithConsole([['error', 'Failed to load'], ['info', 'ready']]);
    const emitRuntime = vi.fn<(type: string, payload: unknown) => Promise<void>>(async () => undefined);
    const ctx = { browser: controller, emitRuntime } as unknown as CodeAgentContext;
    const call = { id: 'c1', name: 'browser_console', input: { sessionId: 's1' } };

    const first = await browserConsole({} as ToolHost, call, ctx);
    expect(first.isError).toBeFalsy();
    expect(first.content).toContain('console: [error] Failed to load');
    expect(emitRuntime).toHaveBeenCalledTimes(1);
    expect(emitRuntime).toHaveBeenCalledWith('browser.console.message', {
      sessionId: 's1',
      messages: [
        { level: 'error', text: 'Failed to load' },
        { level: 'info', text: 'ready' },
      ],
      omitted: 0,
    });

    emitRuntime.mockClear();
    await browserConsole({} as ToolHost, call, ctx);
    expect(emitRuntime.mock.calls.filter(([type]) => type === 'browser.console.message')).toHaveLength(0);
  });
});
