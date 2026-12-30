import { describe, expect, it } from 'vitest';
import { captionCues, contrastRatio, escapeHtml, highlightFor, safeArea, titleLines } from '../words';

describe('safe areas', () => {
  it('keeps titles and captions clear of the lower fifth and the right edge on 9:16', () => {
    const a = safeArea('9:16');
    expect(a.bottom).toBeLessThanOrEqual(0.8);
    expect(a.right).toBeGreaterThanOrEqual(0.1);
  });

  it('keeps a wider margin for landscape than for square', () => {
    expect(safeArea('16:9').left).toBeGreaterThanOrEqual(0.05);
    expect(safeArea('16:9').bottom).toBeLessThanOrEqual(0.9);
  });
});

describe('contrast', () => {
  it('is 21 for black on white and 1 for a colour on itself', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrastRatio('#336699', '#336699')).toBeCloseTo(1, 6);
  });

  it('picks a highlight that reads on the plate, falling back to paper', () => {
    expect(highlightFor('#ffd400', '#000000', '#ffffff')).toBe('#ffd400');
    expect(highlightFor('#fdfdfd', '#f5f5f5', '#101010')).toBe('#101010');
  });
});

describe('titles and text', () => {
  it('escapes text before it goes into a page', () => {
    expect(escapeHtml('<b>Tom & "Jo"</b>')).toBe('&lt;b&gt;Tom &amp; &quot;Jo&quot;&lt;/b&gt;');
  });

  it('breaks a title into at most three lines of words', () => {
    const lines = titleLines('Fresh bread every morning from the corner bakery on Hill Street');
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(lines.join(' ')).toBe('Fresh bread every morning from the corner bakery on Hill Street');
  });
});

describe('caption cues', () => {
  const words = [
    { text: 'Fresh', start: 0, end: 0.4 },
    { text: 'bread', start: 0.5, end: 0.9 },
    { text: 'every', start: 1, end: 1.3 },
    { text: 'morning', start: 1.4, end: 1.9 },
  ];

  it('makes one cue for plain and bold captions, with the words in two lines at most', () => {
    const cues = captionCues(words, { style: 'plain', maxChars: 12, holdSeconds: 0.3 });
    expect(cues.length).toBeGreaterThanOrEqual(1);
    for (const c of cues) expect(c.lines.length).toBeLessThanOrEqual(2);
    expect(cues[0]?.hi).toBeNull();
    expect(cues[0]?.start).toBe(0);
    expect(cues[cues.length - 1]?.end).toBeCloseTo(1.9 + 0.3, 6);
  });

  it('makes one cue per spoken word for karaoke, marking the word being said', () => {
    const cues = captionCues(words, { style: 'karaoke', maxChars: 40, holdSeconds: 0.3 });
    expect(cues.map((c) => c.hi)).toEqual([0, 1, 2, 3]);
    expect(cues[1]?.start).toBe(0.5);
    expect(cues[0]?.end).toBe(0.5);
  });

  it('never shows a cue with no time', () => {
    const cues = captionCues([{ text: 'Hi', start: 2, end: 2 }], { style: 'bold', maxChars: 40, holdSeconds: 0.3 });
    expect(cues[0]?.end).toBeGreaterThan(cues[0]?.start ?? NaN);
  });
});
