// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener<T> = (value: T) => void;
interface FakePty {
  pid: number;
  process: string;
  writes: string[];
  sizes: Array<[number, number]>;
  killed: boolean;
  emitData(chunk: string): void;
  emitExit(code: number): void;
  onData(listener: Listener<string>): { dispose(): void };
  onExit(listener: Listener<{ exitCode: number }>): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

const spawned = vi.hoisted(() => [] as FakePty[]);

vi.mock('@lydell/node-pty', () => ({
  spawn: () => {
    const dataListeners = new Set<Listener<string>>();
    const exitListeners = new Set<Listener<{ exitCode: number }>>();
    const pty: FakePty = {
      pid: 1000 + spawned.length,
      process: 'zsh',
      writes: [],
      sizes: [],
      killed: false,
      emitData: (chunk) => dataListeners.forEach((listener) => listener(chunk)),
      emitExit: (code) => exitListeners.forEach((listener) => listener({ exitCode: code })),
      onData: (listener) => (dataListeners.add(listener), { dispose: () => dataListeners.delete(listener) }),
      onExit: (listener) => (exitListeners.add(listener), { dispose: () => exitListeners.delete(listener) }),
      write: (data) => pty.writes.push(data),
      resize: (cols, rows) => pty.sizes.push([cols, rows]),
      kill: () => {
        pty.killed = true;
      },
    };
    spawned.push(pty);
    return pty;
  },
}));

const { createPtySession, disposePtySession, listPtySessions, readPtySession, sweepPtySessions } = await import('@/lib/code-space/runtime/ptySessionManager');
const terminal = await import('../terminal');
const { gateValue } = await import('../gate');
void gateValue;

const ROOT = '/tmp/codoptic-terminal-test';
const PHONE = 'phone-a';
const OTHER = 'phone-b';

/** Each session's fake shell, kept when the session is made, so it can still be inspected after the session is closed. */
const shells = new Map<string, FakePty>();
const track = <T extends { id: string; pty: unknown }>(session: T): T => {
  shells.set(session.id, session.pty as FakePty);
  return session;
};
const ptyOf = (id: string): FakePty => {
  const shell = shells.get(id);
  if (!shell) throw new Error(`no shell for ${id}`);
  return shell;
};

/** Reads a server-sent response into frames, stopping after `frames` events or when the stream ends. */
async function readFrames(response: Response, count: number): Promise<Array<{ event: string; id: number; data: Record<string, unknown> }>> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const out: Array<{ event: string; id: number; data: Record<string, unknown> }> = [];
  let buffer = '';
  while (out.length < count) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) !== -1 && out.length < count) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const fields = Object.fromEntries(block.split('\n').filter((line) => line.includes(': ')).map((line) => [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2)]));
      if (!fields.event) continue;
      out.push({ event: fields.event, id: Number(fields.id), data: JSON.parse(fields.data ?? 'null') });
    }
  }
  await reader.cancel().catch(() => undefined);
  return out;
}

const open = (phone = PHONE) => {
  const result = terminal.openPhoneTerminal(phone, ROOT, 'demo');
  if (!result.ok) throw new Error(result.said);
  track(listPtySessions().find((session) => session.id === result.terminal.id)!);
  return result.terminal.id;
};

beforeEach(() => {
  spawned.length = 0;
});
afterEach(() => {
  for (const session of listPtySessions()) disposePtySession(session.id);
  shells.clear();
  vi.useRealTimers();
});

describe('phone terminal output replay', () => {
  it('a reconnect gets exactly what it missed, with no gap and no repeat', async () => {
    const id = open();
    ptyOf(id).emitData('hello');
    const first = new AbortController();
    const live = terminal.phoneTerminalStream(PHONE, id, null, first.signal)!;
    expect(await readFrames(live, 1)).toEqual([{ event: 'output', id: 5, data: { text: 'hello' } }]);
    first.abort();

    ptyOf(id).emitData(' world');
    const again = terminal.phoneTerminalStream(PHONE, id, 5, new AbortController().signal)!;
    expect(await readFrames(again, 1)).toEqual([{ event: 'output', id: 11, data: { text: ' world' } }]);
  });

  it('a reconnect from inside what was kept gets the rest of it, from the right place', async () => {
    const id = open();
    ptyOf(id).emitData('hello world');
    const frames = await readFrames(terminal.phoneTerminalStream(PHONE, id, 3, new AbortController().signal)!, 1);
    expect(frames).toEqual([{ event: 'output', id: 11, data: { text: 'lo world' } }]);
  });

  it('when the place is too old it sends a reset, then everything still kept', async () => {
    const id = open();
    ptyOf(id).emitData('x'.repeat(600_000));
    const frames = await readFrames(terminal.phoneTerminalStream(PHONE, id, 0, new AbortController().signal)!, 2);
    expect(frames[0]).toEqual({ event: 'reset', id: 600_000, data: { from: 216_000 } });
    expect(frames[1]!.event).toBe('output');
    expect((frames[1]!.data.text as string).length).toBe(384_000);
    expect(frames[1]!.id).toBe(600_000);
  });

  it('sends the exit code, and the stream does not end the shell', async () => {
    const id = open();
    const response = terminal.phoneTerminalStream(PHONE, id, null, new AbortController().signal)!;
    ptyOf(id).emitExit(3);
    const frames = await readFrames(response, 1);
    expect(frames).toEqual([{ event: 'exit', id: 0, data: { code: 3 } }]);
    expect(terminal.ownPhoneTerminal(PHONE, id)).not.toBeNull();
  });

  it('after a clear, output from before it is not replayed', () => {
    const id = open();
    ptyOf(id).emitData('old');
    readPtySession(id, 100, true);
    ptyOf(id).emitData('new');
    expect(readPtySession(id, 100)?.output).toBe('new');
  });

  it('parses Last-Event-ID or ?after=, and refuses anything else', () => {
    expect(terminal.parseAfter('42', '7')).toBe(42);
    expect(terminal.parseAfter(null, '7')).toBe(7);
    expect(terminal.parseAfter(null, null)).toBeNull();
    expect(terminal.parseAfter('-1', null)).toBeNull();
    expect(terminal.parseAfter('12abc', null)).toBeNull();
  });
});

describe('phone terminal input', () => {
  it('writes each number once and in order; a repeat is answered and not written again', () => {
    const id = open();
    expect(terminal.sendPhoneInput(PHONE, id, 1, 'ls\n')).toEqual({ status: 200, seq: 1 });
    expect(terminal.sendPhoneInput(PHONE, id, 1, 'ls\n')).toEqual({ status: 200, seq: 1 });
    expect(terminal.sendPhoneInput(PHONE, id, 2, 'pwd\n').status).toBe(200);
    expect(ptyOf(id).writes).toEqual(['ls\n', 'pwd\n']);
  });

  it('refuses a number that skips one, so the phone sends the missing one first', () => {
    const id = open();
    const skipped = terminal.sendPhoneInput(PHONE, id, 2, 'x');
    expect(skipped).toMatchObject({ status: 409, expected: 1 });
    expect(ptyOf(id).writes).toEqual([]);
  });

  it('refuses a paste over 64 KB and tells the person to send it in parts', () => {
    const id = open();
    const outcome = terminal.sendPhoneInput(PHONE, id, 1, 'a'.repeat(64 * 1024 + 1));
    expect(outcome.status).toBe(413);
    expect(ptyOf(id).writes).toEqual([]);
  });

  it('reports the last input applied, so a reloaded page carries on from it', () => {
    const id = open();
    terminal.sendPhoneInput(PHONE, id, 1, 'a');
    terminal.sendPhoneInput(PHONE, id, 2, 'b');
    expect(terminal.listPhoneTerminals(PHONE, ROOT)[0]!.inputSeq).toBe(2);
  });
});

describe('phone terminal ownership', () => {
  it('a phone sees, types in, resizes and closes only its own terminals', () => {
    const id = open();
    expect(terminal.ownPhoneTerminal(OTHER, id)).toBeNull();
    expect(terminal.sendPhoneInput(OTHER, id, 1, 'x')).toEqual({ status: 404, said: 'That terminal is no longer open.' });
    expect(terminal.resizePhoneTerminal(OTHER, id, 100, 30)).toBe(false);
    expect(terminal.listPhoneTerminals(OTHER, ROOT)).toEqual([]);
    expect(terminal.phoneTerminalStream(OTHER, id, null, new AbortController().signal)).toBeNull();
    expect(terminal.closePhoneTerminal(OTHER, id).ok).toBe(false);
    expect(terminal.ownPhoneTerminal(PHONE, id)).not.toBeNull();
  });

  it('never reaches an agent run shell or a laptop panel shell', () => {
    const agent = track(createPtySession(ROOT, 80, 24, 'run-1'));
    const laptop = track(createPtySession(ROOT, 80, 24));
    for (const session of [agent, laptop]) {
      expect(terminal.ownPhoneTerminal(PHONE, session.id)).toBeNull();
      expect(terminal.sendPhoneInput(PHONE, session.id, 1, 'rm -rf x')).toEqual({ status: 404, said: 'That terminal is no longer open.' });
      expect(terminal.resizePhoneTerminal(PHONE, session.id, 100, 30)).toBe(false);
      expect(terminal.closePhoneTerminal(PHONE, session.id).ok).toBe(false);
      expect(terminal.phoneTerminalStream(PHONE, session.id, null, new AbortController().signal)).toBeNull();
    }
    expect(agent.pty).toBeDefined();
    expect(ptyOf(agent.id).killed).toBe(false);
    expect(ptyOf(laptop.id).killed).toBe(false);
    expect(terminal.listPhoneTerminals(PHONE, ROOT)).toEqual([]);
  });

  it('allows at most six at once from a phone, and does not count a laptop shell', () => {
    track(createPtySession(ROOT, 80, 24));
    for (let i = 0; i < 6; i += 1) open();
    const seventh = terminal.openPhoneTerminal(PHONE, ROOT, 'demo');
    expect(seventh).toMatchObject({ ok: false, code: 'limit' });
    expect(seventh.ok ? '' : seventh.said).toContain('6 terminals');
    expect(terminal.openPhoneTerminal(OTHER, ROOT, 'demo').ok).toBe(true);
  });

  it('closing one frees a place and stops the shell', () => {
    const id = open();
    expect(terminal.closePhoneTerminal(PHONE, id)).toEqual({ ok: true, said: 'Closed the terminal.' });
    expect(ptyOf(id).killed).toBe(true);
    expect(terminal.ownPhoneTerminal(PHONE, id)).toBeNull();
  });
});

describe('phone terminal idle closing', () => {
  it('closes a phone terminal after a day with no input and no output, and not during a long silent build', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T10:00:00Z') });
    const idle = open();
    const busy = open();
    vi.setSystemTime(new Date('2026-01-02T09:00:00Z'));
    ptyOf(busy).emitData('still here');
    sweepPtySessions();
    expect(terminal.ownPhoneTerminal(PHONE, idle)).not.toBeNull();

    vi.setSystemTime(new Date('2026-01-02T10:00:30Z'));
    sweepPtySessions();
    expect(terminal.ownPhoneTerminal(PHONE, idle)).toBeNull();
    expect(ptyOf(idle).killed).toBe(true);
    expect(terminal.ownPhoneTerminal(PHONE, busy)).not.toBeNull();
  });

  it('ends a removed phone’s shells and nobody else’s', () => {
    const mine = open();
    const laptop = track(createPtySession(ROOT, 80, 24));
    terminal.endPhoneTerminals('another-phone');
    expect(terminal.ownPhoneTerminal(PHONE, mine)).not.toBeNull();
    terminal.endPhoneTerminals(PHONE);
    expect(ptyOf(mine).killed).toBe(true);
    expect(listPtySessions().some((session) => session.id === laptop.id)).toBe(true);
  });

  it('typing counts as activity', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T10:00:00Z') });
    const id = open();
    vi.setSystemTime(new Date('2026-01-02T09:00:00Z'));
    terminal.sendPhoneInput(PHONE, id, 1, 'x');
    vi.setSystemTime(new Date('2026-01-02T11:00:00Z'));
    sweepPtySessions();
    expect(terminal.ownPhoneTerminal(PHONE, id)).not.toBeNull();
  });

  it('leaves a laptop shell on the thirty-minute rule', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T10:00:00Z') });
    const laptop = track(createPtySession(ROOT, 80, 24));
    vi.setSystemTime(new Date('2026-01-01T10:11:00Z'));
    sweepPtySessions();
    expect(listPtySessions().some((session) => session.id === laptop.id)).toBe(true);
  });

  it('keeps an exited phone terminal for a minute so its code can be shown, then drops it', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'], now: new Date('2026-01-01T10:00:00Z') });
    const id = open();
    ptyOf(id).emitExit(0);
    expect(terminal.ownPhoneTerminal(PHONE, id)).not.toBeNull();
    vi.advanceTimersByTime(61_000);
    expect(terminal.ownPhoneTerminal(PHONE, id)).toBeNull();
  });
});

describe('phone terminal last line', () => {
  it('shows the last printed line without colour codes', () => {
    const id = open();
    ptyOf(id).emitData('\u001b[32muser@mac\u001b[0m project % ');
    expect(terminal.listPhoneTerminals(PHONE, ROOT).find((item) => item.id === id)?.lastLine).toBe('user@mac project %');
  });
});
