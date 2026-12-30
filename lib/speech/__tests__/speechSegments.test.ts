import { describe, expect, it } from 'vitest';
import { keepSpeech, type SpeechSegment } from '../speechSegments';

// Shaped as the Whisper helper sends it: the text and the model's own confidence for each piece.
const tone: SpeechSegment[] = [{ text: ' Thank you.', no_speech_prob: 0.92, avg_logprob: -1.7, compression_ratio: 0.9 }];
const hum: SpeechSegment[] = [{ text: ' you', no_speech_prob: 0.81, avg_logprob: -1.3, compression_ratio: 1.1 }];
const silence: SpeechSegment[] = [{ text: ' ', no_speech_prob: 0.99, avg_logprob: -2.0, compression_ratio: 0.5 }];
const quietThankYou: SpeechSegment[] = [{ text: ' Thank you.', no_speech_prob: 0.7, avg_logprob: -0.35, compression_ratio: 1.2 }];
const normalSpeech: SpeechSegment[] = [{ text: ' Remind me at 3pm.', no_speech_prob: 0.02, avg_logprob: -0.2, compression_ratio: 1.3 }];
const noise: SpeechSegment = { text: ' Thank you. Thank you.', no_speech_prob: 0.85, avg_logprob: -1.4, compression_ratio: 1.0 };
const speechPiece: SpeechSegment = { text: ' Remind me', no_speech_prob: 0.03, avg_logprob: -0.25, compression_ratio: 1.2 };
const speechEnd: SpeechSegment = { text: ' at 3pm.', no_speech_prob: 0.04, avg_logprob: -0.3, compression_ratio: 1.1 };
const repeating: SpeechSegment[] = [{ text: ' Okay okay okay okay', no_speech_prob: 0.1, avg_logprob: -0.4, compression_ratio: 3.1 }];

describe('keepSpeech', () => {
  it('drops a steady tone that the model reads as "Thank you."', () => {
    expect(keepSpeech(tone)).toBe('');
  });

  it('drops a hum that the model reads as a word', () => {
    expect(keepSpeech(hum)).toBe('');
  });

  it('gives nothing for silence, with or without a segment', () => {
    expect(keepSpeech([])).toBe('');
    expect(keepSpeech(silence)).toBe('');
  });

  it('keeps a quiet real "Thank you", because the model is still confident in it', () => {
    expect(keepSpeech(quietThankYou)).toBe('Thank you.');
  });

  it('keeps normal speech', () => {
    expect(keepSpeech(normalSpeech)).toBe('Remind me at 3pm.');
  });

  it('keeps the speech and drops the noise in a mixed recording', () => {
    expect(keepSpeech([speechPiece, noise, speechEnd])).toBe('Remind me at 3pm.');
  });

  it('drops noise by the confidence in its words alone, since large-v3-turbo answers 0 for no_speech_prob every time', () => {
    // Readings measured on this Mac on 31 Dec 2026: a fan, a 440 Hz tone, then a clear "No." and a "Stop." over noise.
    expect(keepSpeech([{ text: ' sounds', no_speech_prob: 0, avg_logprob: -3.42, compression_ratio: 0.4 }])).toBe('');
    expect(keepSpeech([{ text: ' Hi.', no_speech_prob: 0, avg_logprob: -2.83, compression_ratio: 0.4 }])).toBe('');
    expect(keepSpeech([{ text: ' No.', no_speech_prob: 0, avg_logprob: -0.66, compression_ratio: 0.4 }])).toBe('No.');
    expect(keepSpeech([{ text: ' Stop.', no_speech_prob: 0, avg_logprob: -0.74, compression_ratio: 0.4 }])).toBe('Stop.');
  });

  it('drops a segment that repeats itself, even when the model is confident in it', () => {
    expect(keepSpeech(repeating)).toBe('');
  });

  it('keeps a segment whose confidence fields are missing, so a reply without them is unchanged', () => {
    expect(keepSpeech([{ text: ' Hello.' }])).toBe('Hello.');
    expect(keepSpeech([{ text: ' Hello.', no_speech_prob: null, avg_logprob: null, compression_ratio: null }])).toBe('Hello.');
  });
});
