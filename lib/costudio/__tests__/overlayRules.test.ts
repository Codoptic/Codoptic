import { describe, expect, it } from 'vitest';
import { captionBox, captionCues, captionHighlight, captionOptions, cueAt, frameSize, plateCss, titleBox, titleWrap } from '../overlayRules';
import { contrastRatio } from '../overlayRules';

const brand = { ink: '#14181f', paper: '#f5efe6', accent: '#ffb000', font: 'Inter' as const };

describe('shared caption and title rules', () => {
  const words = [
    { text: 'Fresh', start: 0, end: 0.4 },
    { text: 'bread', start: 0.5, end: 0.9 },
    { text: 'every', start: 1, end: 1.3 },
    { text: 'morning', start: 1.4, end: 1.9 },
  ];

  it('gives phones shorter caption lines and wraps titles narrower there', () => {
    expect(captionOptions('9:16', 'plain').maxChars).toBe(22);
    expect(captionOptions('16:9', 'karaoke').maxChars).toBe(40);
    expect(titleWrap('9:16')).toBe(16);
    expect(titleWrap('1:1')).toBe(30);
  });

  it('finds the caption on screen at a time, the latest to start, and none between captions', () => {
    const cues = captionCues(words, { style: 'plain', maxChars: 12, holdSeconds: 0.3 });
    expect(cueAt(cues, 0.1)).toBe(0);
    expect(cueAt(cues, 999)).toBe(-1);
    const karaoke = captionCues(words, { style: 'karaoke', maxChars: 40, holdSeconds: 0.3 });
    expect(cueAt(karaoke, 0.6)).toBe(1);
  });

  it('a plain caption is light and a highlighted one is bold, on the same box', () => {
    expect(captionBox('16:9', 'plain').weight).toBe(500);
    expect(captionBox('16:9', 'karaoke').weight).toBe(800);
    expect(captionBox('16:9', 'plain').bottomShare).toBeCloseTo(0.1, 6);
  });

  it('uses the ink colour as a dark rounded plate and reads the highlight against it', () => {
    expect(plateCss(brand)).toBe('rgba(20,24,31,0.72)');
    expect(contrastRatio(captionHighlight(brand), brand.ink)).toBeGreaterThanOrEqual(4.5);
    expect(titleBox().maxWidthShare).toBe(0.8);
  });

  it('gives the same pixel size for a shape at half and full size', () => {
    expect(frameSize('16:9', false)).toEqual({ width: 1920, height: 1080 });
    expect(frameSize('16:9', true)).toEqual({ width: 960, height: 540 });
    expect(frameSize('9:16', true)).toEqual({ width: 540, height: 960 });
  });
});
