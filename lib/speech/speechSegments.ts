/**
 * Decides which pieces of a local transcription are speech, from the model's own confidence for each piece. It never
 * looks at the words, so a real "Thank you" is kept whenever the model is confident in it.
 *
 * The fields are the ones Whisper gives for each segment, under the same names the helper passes through.
 */
export interface SpeechSegment {
  text: string;
  no_speech_prob?: number | null;
  avg_logprob?: number | null;
  compression_ratio?: number | null;
}

/**
 * Whisper's own defaults. A segment is dropped only when the model thinks it is probably not speech (no_speech_prob above
 * NO_SPEECH_PROB) AND it is not confident in the words (avg_logprob below LOW_CONFIDENCE). Needing both keeps a quiet
 * speaker, whose words the model is sure of, even when the sound is faint. Chosen from Whisper's defaults, not tuned:
 * check against a real quiet recording before changing them.
 */
export const NO_SPEECH_PROB = 0.6;
export const LOW_CONFIDENCE = -1.0;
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
  const notSpeech = segment.no_speech_prob != null && segment.no_speech_prob > NO_SPEECH_PROB;
  const unsure = segment.avg_logprob != null && segment.avg_logprob < LOW_CONFIDENCE;
  const repeating = segment.compression_ratio != null && segment.compression_ratio > REPEATING;
  return (notSpeech && unsure) || repeating;
}
