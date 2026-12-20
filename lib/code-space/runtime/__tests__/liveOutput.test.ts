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

  it('is fast for a long unfinished line: pushing 4 MB takes far less than a second', () => {
    const { live } = make();
    const started = Date.now();
    for (let i = 0; i < 4096; i += 1) live.push('stdout', 'y'.repeat(1024));
    expect(Date.now() - started).toBeLessThan(1000);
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
