/**
 * Which voice says a shot's line. One rule for the export, the player, the timing of the editor and the listen route, so all four
 * say and measure the same sound. Pure: the browser imports it too.
 */

/** The voice a film uses when the person has not chosen one. Every route and the film job read the same name, so a cached line is found again. */
export const DEFAULT_VOICE = 'Samantha';

/** The voice to speak with: the person's choice, or the default. */
export function voiceFor(chosen: string): string {
  return chosen.trim() || DEFAULT_VOICE;
}

/** The voice a shot's line is said in: the shot's own voice when it has one, otherwise the film's. */
export function lineVoiceOf(shot: { voice?: string | null }, filmVoice: string): string {
  return voiceFor(shot.voice?.trim() ? shot.voice : filmVoice);
}
