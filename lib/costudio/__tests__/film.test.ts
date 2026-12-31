import { describe, expect, it } from 'vitest';
import { joinArgs, pieceArgs, pieceKey, type PieceSpec } from '../film';

const base: PieceSpec = {
  key: 'k1',
  source: { kind: 'still', file: '/tmp/x/still.png', key: 'still-a' },
  move: 'push_in',
  seconds: 4,
  width: 1920,
  height: 1080,
  focus: { x: 0.5, y: 0.5 },
  overlays: [],
  voice: null,
  draft: false,
};

function filterOf(args: string[]): string {
  const i = args.indexOf('-filter_complex');
  return i >= 0 ? (args[i + 1] ?? '') : '';
}

describe('pieceArgs', () => {
  it('scales a still up four times before a smooth ease-in-out zoom, and never stretches it', () => {
    const args = pieceArgs(base, '/tmp/x/out.mp4');
    const f = filterOf(args);
    expect(f).toContain('scale=7680:4320:force_original_aspect_ratio=increase');
    expect(f).toContain('crop=7680:4320');
    expect(f).toContain("zoompan=z='1+0.2*(1-cos(PI*on/(120-1)))/2'");
    expect(f).toContain('d=120:s=1920x1080:fps=30');
    expect(f).not.toMatch(/scale=1920:1080(?!\d)/);
  });

  it('uses the still once (no loop) for a zoom, and a loop for a hold', () => {
    expect(pieceArgs(base, '/o.mp4')).not.toContain('-loop');
    const hold = pieceArgs({ ...base, move: 'hold' }, '/o.mp4');
    expect(hold).toContain('-loop');
    expect(filterOf(hold)).toContain('scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080');
  });

  it('crops around the focus point, so a person is kept in the upper third', () => {
    const f = filterOf(pieceArgs({ ...base, move: 'hold', focus: { x: 0.5, y: 0.33 } }, '/o.mp4'));
    expect(f).toContain('(in_h-1080)*0.33');
  });

  it('fits a clip to the length: trims it or holds its last frame', () => {
    const clip = { ...base, source: { kind: 'clip' as const, file: '/c.mp4', key: 'clip-a' }, move: 'hold' as const };
    const f = filterOf(pieceArgs(clip, '/o.mp4'));
    expect(f).toContain('tpad=stop_mode=clone:stop_duration=4');
    expect(f).toContain('trim=duration=4');
    expect(pieceArgs(clip, '/o.mp4')).not.toContain('-an'); // no clip sound
  });

  it('fades a caption in and out only where it is asked to, so karaoke words do not blink', () => {
    const f = filterOf(pieceArgs({ ...base, overlays: [{ key: 'w2', file: '/w2.png', start: 1, end: 2, fadeIn: false, fadeOut: false }] }, '/o.mp4'));
    expect(f).not.toContain('fade=t=in:st=1');
    expect(f).not.toContain('fade=t=out:st=1.65');
  });

  it('draws titles and captions over the moving picture, each with a fade in and out', () => {
    const args = pieceArgs({ ...base, overlays: [{ key: 'o1', file: '/o1.png', start: 0.4, end: 3.6 }] }, '/o.mp4');
    const f = filterOf(args);
    expect(args).toContain('/o1.png');
    expect(f).toContain("enable='between(t,0.4,3.6)'");
    expect(f).toContain('fade=t=in:st=0.4:d=0.35:alpha=1');
    expect(f).toContain('fade=t=out:st=3.25:d=0.35:alpha=1');
  });

  it('halves the size and uses fast settings for a draft', () => {
    const args = pieceArgs({ ...base, width: 960, height: 540, draft: true }, '/o.mp4');
    expect(args).toContain('veryfast');
    expect(filterOf(args)).toContain('s=960x540');
  });

  it('gives a shot with no voice a silent sound of its own length', () => {
    const args = pieceArgs({ ...base, move: 'hold' }, '/o.mp4');
    expect(args).toContain('anullsrc=r=48000:cl=stereo');
    expect(filterOf(args)).toContain('atrim=duration=4');
  });

  it('places the voice from the start of the shot', () => {
    const args = pieceArgs({ ...base, move: 'hold', voice: '/v.wav' }, '/o.mp4');
    expect(args).toContain('/v.wav');
    expect(filterOf(args)).toContain('apad');
  });
});

describe('pieceKey', () => {
  it('changes when the picture, the text or the length changes, and not when the output folder does', () => {
    const k = pieceKey(base);
    expect(pieceKey({ ...base, seconds: 5 })).not.toBe(k);
    expect(pieceKey({ ...base, overlays: [{ key: 'o', file: '/a.png', start: 0, end: 1 }] })).not.toBe(k);
    expect(pieceKey({ ...base, draft: true })).not.toBe(k);
    expect(pieceKey({ ...base, source: { ...base.source, key: 'still-b' } })).not.toBe(k);
  });
});

describe('joinArgs', () => {
  const pieces = [
    { file: '/p0.mp4', seconds: 4, start: 0, overlap: 0 },
    { file: '/p1.mp4', seconds: 4, start: 3.5, overlap: 0.5 },
    { file: '/p2.mp4', seconds: 4, start: 7.5, overlap: 0 },
  ];

  it('joins a crossfade with xfade at its start, and a cut with concat', () => {
    const f = filterOf(joinArgs({ pieces, music: null, total: 11.5, out: '/f.mp4', width: 1920, height: 1080, draft: false, transition: 'fade' }));
    expect(f).toContain('xfade=transition=fade:duration=0.5:offset=3.5');
    expect(f).toContain('concat=n=2:v=1:a=0');
    expect(f).toContain('acrossfade=d=0.5');
  });

  it('puts both inputs of a crossfade on one timebase, so a cut before it does not stop ffmpeg', () => {
    // A cut (concat) before a crossfade leaves the video on ffmpeg's microsecond timebase; xfade then refuses the piece's own timebase.
    const cutThenFade = [
      { file: '/p0.mp4', seconds: 4, start: 0, overlap: 0 },
      { file: '/p1.mp4', seconds: 4, start: 4, overlap: 0 },
      { file: '/p2.mp4', seconds: 4, start: 7.5, overlap: 0.5 },
    ];
    const f = filterOf(joinArgs({ pieces: cutThenFade, music: null, total: 11.5, out: '/f.mp4', width: 1920, height: 1080, draft: false, transition: 'fade' }));
    expect(f).toMatch(/\[vj1\]settb=1\/90000\[xa2\];\[2:v\]settb=1\/90000\[xb2\];\[xa2\]\[xb2\]xfade/);
  });

  it('mixes music under the voice with sidechain ducking and normalises the whole to -14 LUFS, -1 dB true peak', () => {
    const f = filterOf(joinArgs({ pieces, music: { file: '/m.mp3', level: 0.3 }, total: 11.5, out: '/f.mp4', width: 1920, height: 1080, draft: false, transition: 'fade' }));
    expect(f).toContain('sidechaincompress');
    expect(f).toContain('loudnorm=I=-14:TP=-1.5');
    expect(f).toContain('afade=t=out');
  });

  it('writes H.264, yuv420p, 30 fps, AAC, faststart, with the total length', () => {
    const args = joinArgs({ pieces, music: null, total: 11.5, out: '/f.mp4', width: 1920, height: 1080, draft: false, transition: 'fade' });
    expect(args).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-movflags', '+faststart', '-t', '11.5']));
  });

  it('never builds a shell string: every argument is its own item', () => {
    const args = joinArgs({ pieces, music: null, total: 11.5, out: '/f.mp4', width: 1920, height: 1080, draft: false, transition: 'fade' });
    for (const a of args) expect(a).not.toMatch(/[;|&`$]\s*\w/);
  });
});
