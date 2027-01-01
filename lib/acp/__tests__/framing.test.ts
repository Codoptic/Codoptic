// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { LineReader, encodeMessage, type FramedItem } from '../framing';

/** A small seeded generator, so a failing trial can be replayed with its seed. */
function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readAll(chunks: string[], limit?: number): FramedItem[] {
  const reader = new LineReader(limit);
  return chunks.flatMap((chunk) => reader.push(chunk));
}

describe('LineReader', () => {
  it('returns each line once, whole, whatever the chunk boundaries', () => {
    const text = '{"a":1}\n{"b":2}\r\n\n  \n{"c":3}\n';
    const whole = readAll([text]);
    expect(whole).toEqual([
      { kind: 'line', text: '{"a":1}' },
      { kind: 'line', text: '{"b":2}' },
      { kind: 'line', text: '{"c":3}' },
    ]);
    const bytewise = readAll(text.split(''));
    expect(bytewise).toEqual(whole);
  });

  it('reports a line over the limit once and reads the next line correctly', () => {
    const big = 'x'.repeat(50);
    expect(readAll([`${big}\n{"ok":1}\n`], 10)).toEqual([{ kind: 'oversize' }, { kind: 'line', text: '{"ok":1}' }]);
    // The same line, cut into pieces: still one report.
    expect(readAll([big.slice(0, 20), big.slice(20), '\n{"ok":1}\n'], 10)).toEqual([{ kind: 'oversize' }, { kind: 'line', text: '{"ok":1}' }]);
  });

  it('counts the raw line length, so a carriage return does not change the answer', () => {
    // 10 characters plus \r is 11 raw: over a limit of 10 whether it arrives whole or in pieces.
    const line = `${'y'.repeat(10)}\r`;
    expect(readAll([`${line}\n`], 10)).toEqual([{ kind: 'oversize' }]);
    expect(readAll([line.slice(0, 5), `${line.slice(5)}\n`], 10)).toEqual([{ kind: 'oversize' }]);
    expect(readAll([`${'y'.repeat(9)}\r\n`], 10)).toEqual([{ kind: 'line', text: 'y'.repeat(9) }]);
  });

  it('encodes one message per line with no raw newline inside it', () => {
    const encoded = encodeMessage({ jsonrpc: '2.0', id: 1, result: { text: 'a\nb' } });
    expect(encoded.endsWith('\n')).toBe(true);
    expect(encoded.slice(0, -1).includes('\n')).toBe(false);
    expect(JSON.parse(encoded)).toEqual({ jsonrpc: '2.0', id: 1, result: { text: 'a\nb' } });
  });

  it('keeps the rule "every line exactly once" over seeded random chunkings and limits', () => {
    const failures: number[] = [];
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = rng(seed);
      const limit = 4 + Math.floor(random() * 30);
      const lines: string[] = [];
      for (let i = 0; i < 1 + Math.floor(random() * 12); i += 1) {
        const length = Math.floor(random() * (limit * 2));
        lines.push('z'.repeat(length) + (random() < 0.2 ? '\r' : ''));
      }
      const stream = `${lines.join('\n')}\n`;
      const chunks: string[] = [];
      let at = 0;
      while (at < stream.length) {
        const size = 1 + Math.floor(random() * 9);
        chunks.push(stream.slice(at, at + size));
        at += size;
      }
      const expected: FramedItem[] = lines.flatMap((raw): FramedItem[] => {
        if (raw.length > limit) return [{ kind: 'oversize' }];
        const line = raw.replace(/\r$/, '');
        return line.trim() ? [{ kind: 'line', text: line }] : [];
      });
      const actual = readAll(chunks, limit);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(seed);
    }
    expect(failures).toEqual([]);
  });
});
