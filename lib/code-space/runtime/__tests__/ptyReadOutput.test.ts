import { describe, expect, it, vi } from 'vitest';
import type { PtySession } from '../ptySessionManager';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '../toolExecutor';

// The artifact is not written to disk here; only what the model is given is checked.
vi.mock('@/lib/code-space/agent/artifacts', () => ({
  writeAgentArtifact: async () => ({ artifactId: 'art-test', kind: 'terminal_log', summary: '', content: '' }),
}));

import { terminalRead, terminalWait } from '../tools/terminalTools';

const SECRET = 'AKIAIOSFODNN7EXAMPLE';

/** A session with no shell behind it: the output is put in by the test. */
function fakeSession(id: string, output: string): PtySession {
  const now = Date.now();
  const session = {
    id,
    rootPath: process.cwd(),
    pty: { write: () => {}, kill: () => {}, resize: () => {}, process: 'fake' },
    createdAt: now,
    lastActiveAt: now,
    outputBuffer: [output],
    outputBase: 0,
    outputEnd: output.length,
    lastInputAt: now,
    lastOutputAt: now,
    typed: { text: '', body: '', line: '', known: true },
    phoneInputSeq: 0,
    listeners: new Set(),
  } as unknown as PtySession;
  const store = globalThis as unknown as { __codopticPtySessions?: Map<string, PtySession> };
  store.__codopticPtySessions ??= new Map();
  store.__codopticPtySessions.set(id, session);
  return session;
}

const ctx = { root: process.cwd(), runId: 'run-read', artifacts: new Map(), emitRuntime: async () => {} } as unknown as CodeAgentContext;
const host = {} as never;

describe('terminal_read gives the model text, not terminal codes', () => {
  it('strips colour codes and resolves a progress line that rewrites itself', async () => {
    fakeSession('read-ansi', '\x1b[31mbuild\x1b[0m\n\x1b[32m10%\x1b[0m\r100%\ndone\n');
    const result = await terminalRead(host, { id: 'r1', name: 'terminal_read', input: { sessionId: 'read-ansi' } } as ToolCall, ctx);
    expect(result.content).not.toContain('\x1b[');
    expect(result.content).toContain('build\n100%');
    expect(result.content).toContain('100%\ndone');
    expect(result.content).not.toContain('10%');
  });

  it('redacts a secret the way run_command output is redacted', async () => {
    fakeSession('read-secret', `key ${SECRET}\n`);
    const result = await terminalRead(host, { id: 'r2', name: 'terminal_read', input: { sessionId: 'read-secret' } } as ToolCall, ctx);
    expect(result.content).not.toContain(SECRET);
  });

  it('keeps the newest output when the text is too long to give whole', async () => {
    fakeSession('read-long', `${'a'.repeat(30_000)}\nNEWEST_LINE\n`);
    const result = await terminalRead(host, { id: 'r3', name: 'terminal_read', input: { sessionId: 'read-long' } } as ToolCall, ctx);
    expect(result.content).toContain('NEWEST_LINE');
  });
});

/** Prints text into the session once the wait has started, so the wait sees it as new output. */
function printLater(session: PtySession, text: string) {
  setTimeout(() => {
    session.outputBuffer.push(text);
    session.outputEnd += text.length;
  }, 50);
}

describe('terminal_wait gives the model text, not terminal codes', () => {
  it('strips codes, resolves progress lines and redacts', async () => {
    const session = fakeSession('wait-clean', '');
    printLater(session, `\x1b[1mready\x1b[0m 1%\r2%\r100% ${SECRET}\n`);
    const result = await terminalWait(host, { id: 'w1', name: 'terminal_wait', input: { sessionId: 'wait-clean', pattern: 'ready', timeoutMs: 1000 } } as ToolCall, ctx);
    expect(result.content).not.toContain('\x1b[');
    expect(result.content).toContain('100%');
    expect(result.content).not.toContain('1%');
    expect(result.content).not.toContain(SECRET);
  });

  it('keeps the newest output when the text is too long to give whole', async () => {
    const session = fakeSession('wait-long', '');
    printLater(session, `${'b'.repeat(30_000)}\nLAST_LINE\n`);
    const result = await terminalWait(host, { id: 'w2', name: 'terminal_wait', input: { sessionId: 'wait-long', pattern: 'LAST_LINE', timeoutMs: 1000 } } as ToolCall, ctx);
    expect(result.content).toContain('LAST_LINE');
  });
});
