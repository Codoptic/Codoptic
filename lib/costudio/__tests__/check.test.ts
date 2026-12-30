import { describe, expect, it } from 'vitest';
import { judge, parseBlack, parseEbur, parseFreeze, parseProbe, type Measured } from '../check';

const good: Measured = {
  seconds: 30.02, planSeconds: 30, width: 1920, height: 1080, expectWidth: 1920, expectHeight: 1080, fps: 30, pix: 'yuv420p', vcodec: 'h264', acodec: 'aac',
  lufs: -14.2, truePeak: -1.6, black: [], freeze: [], silence: [], plannedHolds: [], plannedFades: [], voiced: [],
};

describe('parsers', () => {
  it('reads ffprobe JSON', () => {
    const json = JSON.stringify({
      format: { duration: '30.020000' },
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, r_frame_rate: '30/1', pix_fmt: 'yuv420p' },
        { codec_type: 'audio', codec_name: 'aac' },
      ],
    });
    const p = parseProbe(json);
    expect(p).toEqual({ seconds: 30.02, width: 1920, height: 1080, fps: 30, pix: 'yuv420p', vcodec: 'h264', acodec: 'aac' });
  });

  it('reads the integrated loudness and the true peak from ebur128', () => {
    const log = 'Summary:\n\n  Integrated loudness:\n    I:         -14.1 LUFS\n    Threshold: -24.4 LUFS\n\n  True peak:\n    Peak:       -1.4 dBFS\n';
    expect(parseEbur(log)).toEqual({ lufs: -14.1, truePeak: -1.4 });
  });

  it('ignores the running readings before the summary', () => {
    const running = '[Parsed_ebur128_0] t: 0.1 TARGET:-23 LUFS M: -70.0 I: -70.0 LUFS LRA: 0.0 LU FTPK: -90 dBFS TPK: -90 dBFS\n';
    const summary = 'Summary:\n\n  Integrated loudness:\n    I:         -14.0 LUFS\n\n  True peak:\n    Peak:       -1.6 dBFS\n';
    expect(parseEbur(running + summary)).toEqual({ lufs: -14, truePeak: -1.6 });
  });

  it('reads black and frozen parts', () => {
    expect(parseBlack('[blackdetect @ 1] black_start:0 black_end:0.5 black_duration:0.5\n')).toEqual([{ start: 0, end: 0.5 }]);
    expect(parseFreeze('lavfi.freezedetect.freeze_start: 4.2\nlavfi.freezedetect.freeze_duration: 1.6\nlavfi.freezedetect.freeze_end: 5.8\n')).toEqual([{ start: 4.2, end: 5.8 }]);
  });
});

describe('judge', () => {
  it('passes a film that matches its plan', () => {
    const findings = judge(good);
    expect(findings.filter((f) => f.level === 'fail')).toEqual([]);
    expect(findings.every((f) => f.level === 'ok' || f.level === 'warn')).toBe(true);
  });

  it('fails a film more than 0.1 s from its plan', () => {
    const f = judge({ ...good, seconds: 30.4 });
    expect(f.some((x) => x.level === 'fail' && /length/i.test(x.text))).toBe(true);
  });

  it('fails a true peak above -1 dB and warns on loudness away from -14 LUFS', () => {
    const f = judge({ ...good, truePeak: -0.4, lufs: -9 });
    expect(f.some((x) => x.level === 'fail' && /peak/i.test(x.text))).toBe(true);
    expect(f.some((x) => x.level === 'warn' && /loud/i.test(x.text))).toBe(true);
  });

  it('warns on black or frozen parts that were not planned, and lets planned holds freeze', () => {
    const planned = judge({ ...good, plannedHolds: [{ start: 4, end: 9 }], freeze: [{ start: 4.2, end: 8.9 }], black: [{ start: 12, end: 13 }] });
    expect(planned.some((x) => x.level === 'warn' && /frozen/i.test(x.text))).toBe(false);
    expect(planned.some((x) => x.level === 'warn' && /black/i.test(x.text))).toBe(true);
  });

  it('fails a shot with a spoken line that has no sound', () => {
    const f = judge({ ...good, voiced: [{ shot: 'Shot 2', start: 5, end: 8, silentFraction: 1 }] });
    expect(f.some((x) => x.level === 'fail' && /Shot 2/.test(x.text))).toBe(true);
  });

  it('fails the wrong size or frame rate', () => {
    const f = judge({ ...good, width: 1080, height: 1920, fps: 25 });
    expect(f.filter((x) => x.level === 'fail').length).toBeGreaterThanOrEqual(2);
  });
});
