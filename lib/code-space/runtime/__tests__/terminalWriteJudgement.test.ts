import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '../toolExecutor';

// Only the judgement is tested: the session store and the write are replaced, so no shell is started and no command runs.
const store = vi.hoisted(() => ({
  sessions: new Map<string, { id: string; rootPath: string; pty?: { process?: string }; typed: unknown }>(),
  written: [] as string[],
}));

vi.mock('../ptySessionManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ptySessionManager')>();
  const { foldTerminalInput } = await import('../terminalInput');
  return {
    ...actual,
    getPtySession: (id: string) => store.sessions.get(id),
    writePtySession: (id: string, data: string) => {
      const session = store.sessions.get(id);
      if (!session) return false;
      session.typed = foldTerminalInput(session.typed as never, data).state;
      store.written.push(data);
      return true;
    },
  };
});

import { emptyTypedInput } from '../terminalInput';
import { terminalWrite } from '../tools/terminalTools';

const root = process.cwd();
const parked: string[] = [];
/** When set, the person approves what is asked: the stub records it and lets the write go on. */
const approval = { approveAll: false };
const host = {
  decide: () => ({ permission: 'auto' as const, approvalRequired: false, reason: '' }),
  parkApproval: async (_call: ToolCall, _ctx: CodeAgentContext, name: string, reason: string) => {
    parked.push(`${name}: ${reason}`);
    return approval.approveAll ? null : { content: 'PARKED', isError: true };
  },
} as never;

function ctx(autonomy: string = 'auto_safe_tools'): CodeAgentContext {
  return {
    root,
    runId: 'run-judge',
    autonomy,
    emitRuntime: async () => {},
    emit: () => {},
    ledger: new Map(),
    readFiles: new Set(),
    writeAllowlist: undefined,
  } as unknown as CodeAgentContext;
}

let callNo = 0;
async function write(data: string, sessionId = 'pty-1', level = 'auto_safe_tools') {
  callNo += 1;
  return terminalWrite(host, { id: `w${callNo}`, name: 'terminal_write', input: { sessionId, data } } as ToolCall, ctx(level));
}

describe('terminal_write judges the whole line the session is building', () => {
  beforeEach(() => {
    store.sessions.clear();
    store.written.length = 0;
    parked.length = 0;
    store.sessions.set('pty-1', { id: 'pty-1', rootPath: root, pty: { process: 'zsh' }, typed: emptyTypedInput() });
  });

  it('refuses a dangerous command sent in two calls, before the completing text is written', async () => {
    await write('rm -rf ');
    const result = await write('$HOME\n');
    expect(result.isError).toBe(true);
    expect(parked.length + (result.content.match(/refused/i) ? 1 : 0)).toBe(1);
    expect(store.written).toEqual(['rm -rf ']);
  });

  it('refuses a dangerous command continued with a trailing backslash', async () => {
    await write('rm -rf \\\n');
    const result = await write('$HOME\n');
    expect(result.isError).toBe(true);
    // The partial command is judged on its own too, so it is parked before the completing text is written.
    expect(parked.length).toBeGreaterThan(0);
    expect(store.written).not.toContain('$HOME\n');
  });

  it('judges what is left after Ctrl-U, not what was erased', async () => {
    const result = await write('rm -rf $HOME\x15ls\n');
    expect(result.isError).toBeFalsy();
    expect(store.written).toEqual(['rm -rf $HOME\x15ls\n']);
  });

  it('takes a line whose content cannot be known (history recall) to the ask path', async () => {
    await write('\x1b[A\n');
    expect(parked).toHaveLength(1);
    expect(store.written).toEqual([]);
  });

  it('does not put a line the person has not finished under approval', async () => {
    const result = await write('rm -rf ');
    expect(result.isError).toBeFalsy();
    expect(parked).toEqual([]);
  });

  it('leaves ordinary input into a program that is not a shell as it was', async () => {
    const result = await write('x = 1\n');
    expect(result.isError).toBeFalsy();
    expect(parked).toEqual([]);
    expect(store.written).toEqual(['x = 1\n']);
  });
});

describe('terminal_write judges from the session\'s own folder', () => {
  beforeEach(() => {
    store.sessions.clear();
    store.written.length = 0;
    parked.length = 0;
  });

  it('judges a line from the folder the terminal started in, not the run shell\'s folder', async () => {
    // The run shell is in the project; this terminal started outside it, so its lines run outside it too.
    store.sessions.set('pty-out', { id: 'pty-out', rootPath: '/', pty: { process: 'zsh' }, typed: emptyTypedInput() });
    const result = await write('ls\n', 'pty-out');
    expect(result.isError).toBe(true);
    expect(parked).toHaveLength(1);
    expect(store.written).toEqual([]);
  });

  it('judges a relative write from the folder a literal cd went to', async () => {
    store.sessions.set('pty-1', { id: 'pty-1', rootPath: root, pty: { process: 'zsh' }, typed: emptyTypedInput() });
    expect((await write('cd lib\n')).isError).toBeFalsy();
    expect((await write('echo x > out.txt\n')).isError).toBeFalsy();
    expect(parked).toEqual([]);
    expect(store.written).toEqual(['cd lib\n', 'echo x > out.txt\n']);
  });

  it('asks for a relative write once the cd target cannot be worked out, but not for reading or running', async () => {
    store.sessions.set('pty-1', { id: 'pty-1', rootPath: root, pty: { process: 'zsh' }, typed: emptyTypedInput() });
    // The policy asks about a cd to a variable already, so the person approves that cd; the folder is then not known.
    approval.approveAll = true;
    try {
      expect((await write('cd $SOME_DIR\n')).isError).toBeFalsy();
    } finally {
      approval.approveAll = false;
    }
    parked.length = 0;
    expect((await write('npx vitest run foo.test.ts\n')).isError).toBeFalsy();
    expect(parked).toEqual([]);
    const result = await write('echo x > out.txt\n');
    expect(result.isError).toBe(true);
    expect(parked).toHaveLength(1);
    expect(store.written).toEqual(['cd $SOME_DIR\n', 'npx vitest run foo.test.ts\n']);
  });

  it('keeps an absolute path judged as it is after a cd', async () => {
    store.sessions.set('pty-1', { id: 'pty-1', rootPath: root, pty: { process: 'zsh' }, typed: emptyTypedInput() });
    await write('cd lib\n');
    const result = await write('ls /\n');
    expect(result.isError).toBeFalsy();
    expect(parked).toEqual([]);
  });
});

describe('terminal_write asks for an unknown line only where a shell reads it', () => {
  function sessionIn(process: string | undefined) {
    store.sessions.set('pty-fg', { id: 'pty-fg', rootPath: root, pty: { process }, typed: emptyTypedInput() });
  }
  beforeEach(() => {
    store.sessions.clear();
    store.written.length = 0;
    parked.length = 0;
  });

  it('does not ask for arrow keys in a REPL, an editor or a menu', async () => {
    for (const fg of ['python3', 'node', 'vim', 'npm']) {
      sessionIn(fg);
      expect((await write('\x1b[A\r', 'pty-fg')).isError).toBeFalsy();
    }
    expect(parked).toEqual([]);
  });

  it('still asks for an unknown line typed at a shell prompt, however the shell is started', async () => {
    for (const fg of ['zsh', '-zsh', '/bin/bash', 'sudo', 'ssh', 'env', undefined]) {
      sessionIn(fg);
      expect((await write('\x1b[A\n', 'pty-fg')).isError).toBe(true);
    }
    expect(parked).toHaveLength(7);
  });
});
