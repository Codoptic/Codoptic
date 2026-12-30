/**
 * Decides which pieces of a local transcription are speech, from the model's own confidence for each piece. It never
 * looks at the words, so a real "Thank you" is kept whenever the model is confident in it.
 *
 * The fields are the ones Whisper gives for each segment, under the same names the helper passes through.
 */
export interface SpeechSegment {
  text: string;
  /** Sent by the helper and not used here: see LOW_CONFIDENCE. */
  no_speech_prob?: number | null;
  avg_logprob?: number | null;
  compression_ratio?: number | null;
}

/**
 * A segment the model is less sure of than this is dropped. Measured on 31 Dec 2026 with large-v3-turbo: 18 made-up noises
 * (tones, hums, hiss, a fan, knocks) against 50 short spoken phrases in three voices, clean and noisy. Ten noises scored below
 * -1.2, and so did only two phrases, both of which had been misheard as other words. The quietest correct phrase scored -0.88.
 *
 * no_speech_prob is not used: this model answers 0 for every clip, and the helper's library already applies it. The noises left
 * (most come back as "Thank you.") score like real speech; a steady one is caught before it is sent (steadySound.ts). A rule on
 * pitch would catch more of them, but it also drops a real "Stop", which matters more.
 */
export const LOW_CONFIDENCE = -1.2;
/** A segment that repeats itself compresses well: Whisper's default. Such loops are how it invents words for noise. */
export const REPEATING = 2.4;

/** Drops the segments the model reads as noise and returns the speech that is left, trimmed. */
export function keepSpeech(segments: SpeechSegment[]): string {
  return segments
    .filter((segment) => !isNoise(segment))
    .map((segment) => segment.text)
    .join('')
    .trim();
}

function isNoise(segment: SpeechSegment): boolean {
  const unsure = segment.avg_logprob != null && segment.avg_logprob < LOW_CONFIDENCE;
  const repeating = segment.compression_ratio != null && segment.compression_ratio > REPEATING;
  return unsure || repeating;
}
