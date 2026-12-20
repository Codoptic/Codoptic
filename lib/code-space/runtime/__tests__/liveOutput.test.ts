import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveOutput } from '../liveOutput';

// Parity audit, Claude Code row 2: a command's output reaches the screen while it runs. The batcher groups lines,
// never shows the harness's own directory trailer, and stops after a cap so a noisy build cannot flood the stream.

const MARKER = '__CODOPTIC_CWD_abc123__:';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function make(options: { maxBytes?: number; intervalMs?: number } = {}) {
  const sent: Array<{ chunk: string; stream: string }> = [];
  const live = new LiveOutput({ marker: MARKER, emit: (chunk, stream) => { sent.push({ chunk, stream }); }, ...options });
  return { live, sent };
}

describe('live command output', () => {
  it('sends complete lines after the interval, not one event per chunk', () => {
    const { live, sent } = make({ intervalMs: 200 });
    live.push('stdout', 'one\ntw');
    live.push('stdout', 'o\nthree\n');
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([{ chunk: 'one\ntwo\nthree\n', stream: 'stdout' }]);
  });

  it('a line printed and then silence still arrives within the interval', () => {
    const { live, sent } = make({ intervalMs: 200 });
    live.push('stdout', 'building...\n');
    vi.advanceTimersByTime(250);
    expect(sent.map((s) => s.chunk)).toEqual(['building...\n']);
  });

  it('holds a partial line until it is finished, and sends it when the command ends', () => {
    const { live, sent } = make();
    live.push('stdout', 'progress 50%');
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([]);
    live.finish();
    expect(sent.map((s) => s.chunk)).toEqual(['progress 50%']);
  });

  it('never shows the directory trailer, even split across chunks', () => {
    const { live, sent } = make();
    live.push('stdout', 'done\n\n__CODOPTIC_');
    live.push('stdout', 'CWD_abc123__:/work/project\n');
    live.finish();
    vi.advanceTimersByTime(1000);
    expect(sent.map((s) => s.chunk).join('')).toBe('done\n\n');
    expect(sent.map((s) => s.chunk).join('')).not.toContain('CODOPTIC_CWD');
  });

  it('keeps stdout and stderr apart', () => {
    const { live, sent } = make();
    live.push('stdout', 'a\n');
    live.push('stderr', 'warning\n');
    live.finish();
    expect(sent.map((s) => s.stream).sort()).toEqual(['stderr', 'stdout']);
  });

  it('stops after the cap with one notice, and finish adds nothing more', () => {
    const { live, sent } = make({ maxBytes: 100, intervalMs: 10 });
    for (let i = 0; i < 50; i += 1) { live.push('stdout', `line number ${i} with some padding\n`); vi.advanceTimersByTime(10); }
    live.finish();
    const text = sent.map((s) => s.chunk).join('');
    expect(text.length).toBeLessThan(400);
    expect(text).toMatch(/more output is not shown live/);
    expect(text.match(/more output is not shown live/g)).toHaveLength(1);
  });

  it('an emit that throws does not break the command', () => {
    const live = new LiveOutput({ marker: MARKER, emit: () => { throw new Error('closed'); } });
    expect(() => { live.push('stdout', 'x\n'); vi.advanceTimersByTime(1000); live.finish(); }).not.toThrow();
  });
});

describe('an unfinished line is bounded and the screen gets clean text (QA C-1)', () => {
  it('does not grow without limit when no newline arrives, and still shows everything', () => {
    const { live, sent } = make({ intervalMs: 100 });
    const chunk = 'x'.repeat(1024);
    for (let i = 0; i < 2000; i += 1) live.push('stdout', chunk);
    live.finish();
    vi.advanceTimersByTime(1000);
    // 2 MB with no newline: held at a few KB, the rest sent as lines, until the cap notice ends the live view.
    const shown = sent.map((item) => item.chunk).join('');
    expect(shown.length).toBeLessThanOrEqual(200_000 + 200);
    expect(shown).toContain('xxxx');
    expect(shown).toMatch(/more output is not shown live/);
    // The batcher's own buffer never holds more than the line cap.
    expect((live as unknown as { partial: { stdout: string } }).partial.stdout.length).toBeLessThanOrEqual(8192);
  });

  it('does not insert line breaks into a long line: the pieces join back to exactly what the command printed (QA pass 3 X4)', () => {
    const { live, sent } = make({ intervalMs: 100 });
    const line = Array.from({ length: 9_500 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
    // Pushed in odd-sized chunks, with a timer flush in the middle of the line, then ended with a newline.
    for (let offset = 0; offset < line.length; offset += 1_777) {
      live.push('stdout', line.slice(offset, offset + 1_777));
      if (offset === 1_777 * 3) vi.advanceTimersByTime(100);
    }
    live.push('stdout', '\nnext line\n');
    live.finish();
    vi.advanceTimersByTime(1000);
    expect(sent.map((item) => item.chunk).join('')).toBe(`${line}\nnext line\n`);
  });

  it('is fast for a long unfinished line: pushing 4 MB takes far less than a second', () => {
    // Real timers: with fake ones the clock does not move during synchronous code, so a slow push could not fail (QA2 F8).
    vi.useRealTimers();
    try {
      const { live } = make();
      const started = performance.now();
      for (let i = 0; i < 4096; i += 1) live.push('stdout', 'y'.repeat(1024));
      expect(performance.now() - started).toBeLessThan(1000);
    } finally {
      vi.useFakeTimers();
    }
  });

  it('removes colour codes and NUL bytes, and keeps the last frame of a carriage-return progress line', () => {
    const { live, sent } = make({ intervalMs: 100 });
    live.push('stdout', '\u001b[32mgreen\u001b[0m text\u0000\n');
    live.push('stdout', 'progress 10%\rprogress 50%\rprogress 100%\n');
    live.push('stdout', 'windows line\r\n');
    live.push('stdout', 'split crlf\r');
    live.push('stdout', '\n');
    vi.advanceTimersByTime(100);
    expect(sent.map((item) => item.chunk).join('')).toBe('green text\nprogress 100%\nwindows line\r\nsplit crlf\r\n');
  });
});

describe('large chunks with no newline (QA2 F1)', () => {
  const heldPartial = (live: LiveOutput) => (live as unknown as { partial: { stdout: string } }).partial.stdout.length;

  it('holds at most one line cap after any push, however large the chunk', () => {
    vi.useRealTimers();
    try {
      for (const size of [4096, 16_384, 65_536, 262_144]) {
        const { live } = make({ maxBytes: 100_000_000 });
        live.push('stdout', 'z'.repeat(size));
        expect(heldPartial(live), `one push of ${size}`).toBeLessThanOrEqual(4096);
      }
      const { live } = make({ maxBytes: 100_000_000 });
      for (let i = 0; i < 8; i += 1) live.push('stdout', 'z'.repeat(8192));
      expect(heldPartial(live)).toBeLessThanOrEqual(4096);
    } finally {
      vi.useFakeTimers();
    }
  });

  it('holds at most one line cap when a huge unfinished line follows a finished one', () => {
    const { live } = make({ maxBytes: 100_000_000 });
    live.push('stdout', `done\n${'q'.repeat(50_000)}`);
    expect(heldPartial(live)).toBeLessThanOrEqual(4096);
  });

  it('takes 64 KB pipe chunks at speed: 16 MB of unbroken output in under two seconds', () => {
    vi.useRealTimers();
    try {
      const { live } = make({ maxBytes: 100_000_000 });
      const chunk = 'x'.repeat(65_536);
      const started = performance.now();
      for (let i = 0; i < 256; i += 1) live.push('stdout', chunk);
      expect(performance.now() - started).toBeLessThan(2000);
      expect(heldPartial(live)).toBeLessThanOrEqual(4096);
    } finally {
      vi.useFakeTimers();
    }
  });

  it('stops showing output at the cap even when no timer has fired yet', () => {
    const { live, sent } = make({ maxBytes: 10_000, intervalMs: 60_000 });
    live.push('stdout', 'a'.repeat(1_000_000));
    // The held lines passed the cap before the timer, so the cap notice goes out at once and nothing else follows.
    expect(sent.map((item) => item.chunk).join('')).toMatch(/more output is not shown live/);
    expect(sent.map((item) => item.chunk).join('').length).toBeLessThan(10_300);
  });

  it('keeps the carriage-return rules: the last frame shows, CRLF stays, a lone CR before a newline stays', () => {
    const { live, sent } = make({ intervalMs: 100 });
    live.push('stdout', 'a\r\r\n');
    live.push('stdout', 'x\ry\rz\n');
    vi.advanceTimersByTime(100);
    expect(sent.map((item) => item.chunk).join('')).toBe('\r\nz\n');
  });
});
