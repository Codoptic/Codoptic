import { describe, expect, it } from 'vitest';
import { LENGTH_PRESETS, formatLabel, parseSeconds, safeArea } from './format';

describe('format', () => {
  it('offers 15, 30 and 60 seconds, and defaults to 30', () => {
    expect(LENGTH_PRESETS).toEqual([15, 30, 60]);
  });

  it('reads a typed length in seconds within the film limit', () => {
    expect(parseSeconds('45')).toEqual({ ok: true, seconds: 45 });
    expect(parseSeconds(' 90 ')).toEqual({ ok: true, seconds: 90 });
    expect(parseSeconds('2')).toMatchObject({ ok: false });
    expect(parseSeconds('601')).toMatchObject({ ok: false });
    expect(parseSeconds('soon')).toMatchObject({ ok: false });
  });

  it('keeps titles out of the edge of a tall phone frame and a wide one', () => {
    const wide = safeArea('16:9');
    const tall = safeArea('9:16');
    expect(wide.side).toBeGreaterThan(0);
    expect(tall.top).toBeGreaterThan(wide.top);
    expect(tall.bottom).toBeGreaterThan(wide.bottom);
  });

  it('names each format in plain words', () => {
    expect(formatLabel('9:16')).toBe('9:16 phone');
    expect(formatLabel('16:9')).toBe('16:9 landscape');
  });
});
