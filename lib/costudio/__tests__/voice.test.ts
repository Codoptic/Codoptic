import { describe, expect, it } from 'vitest';
import { chooseVoice, parseSilences, parseVoices, spreadWords, syllables, voicedSpan, voiceCacheKey } from '../voice';

const SAY = `Albert              en_US    # Hello! My name is Albert.
Karen               en_AU    # Hello! My name is Karen.
Daniel              en_GB    # Hello! My name is Daniel.
Eddy (English (UK)) en_GB    # Hello! My name is Eddy.
Alice               it_IT    # Ciao! Mi chiamo Alice.
`;

describe('voices', () => {
  it('reads the English voices from say -v ?', () => {
    expect(parseVoices(SAY)).toEqual([
      { name: 'Albert', lang: 'en_US' },
      { name: 'Karen', lang: 'en_AU' },
      { name: 'Daniel', lang: 'en_GB' },
      { name: 'Eddy (English (UK))', lang: 'en_GB' },
    ]);
  });

  it('prefers a good en_AU voice and never a joke voice', () => {
    expect(chooseVoice(parseVoices(SAY))).toBe('Karen');
    expect(chooseVoice([{ name: 'Eddy (English (UK))', lang: 'en_GB' }, { name: 'Evan', lang: 'en_US' }])).toBe('Evan');
    expect(chooseVoice([{ name: 'Zarvox', lang: 'en_US' }])).toBe('Samantha');
  });
});

describe('word times without a recogniser', () => {
  it('counts syllables roughly', () => {
    expect(syllables('cat')).toBe(1);
    expect(syllables('banana')).toBe(3);
    expect(syllables('bread')).toBe(1);
    expect(syllables('a')).toBe(1);
  });

  it('spreads words over the voiced span by their syllables', () => {
    const words = spreadWords('one two', 0.5, 2.5);
    expect(words.map((w) => w.text)).toEqual(['one', 'two']);
    expect(words[0]?.start).toBeCloseTo(0.5, 6);
    expect(words[1]?.end).toBeCloseTo(2.5, 6);
    expect(words[0]?.end).toBeCloseTo(words[1]?.start ?? NaN, 6);
  });

  it('reads the silences ffmpeg prints and finds the voiced span', () => {
    const log = '[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: 0.42 | silence_duration: 0.42\n[silencedetect @ 0x1] silence_start: 2.1\n';
    const silences = parseSilences(log);
    expect(silences).toEqual([{ start: 0, end: 0.42 }, { start: 2.1, end: null }]);
    expect(voicedSpan(silences, 2.5)).toEqual({ start: 0.42, end: 2.1 });
  });

  it('treats a line with no silence as voiced all the way through', () => {
    expect(voicedSpan([], 3)).toEqual({ start: 0, end: 3 });
  });
});

describe('cache key', () => {
  it('changes with the words, the voice and the rate, and not otherwise', () => {
    const base = voiceCacheKey({ text: 'Hi', voice: 'Karen', rate: 170 });
    expect(voiceCacheKey({ text: 'Hi', voice: 'Karen', rate: 170 })).toBe(base);
    expect(voiceCacheKey({ text: 'Hi!', voice: 'Karen', rate: 170 })).not.toBe(base);
    expect(voiceCacheKey({ text: 'Hi', voice: 'Lee', rate: 170 })).not.toBe(base);
    expect(voiceCacheKey({ text: 'Hi', voice: 'Karen', rate: 180 })).not.toBe(base);
  });
});
