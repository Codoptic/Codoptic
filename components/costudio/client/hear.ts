/**
 * "Hear it": a shot's own line, said in the shot's voice (or the film's), played for at most ten seconds. One line plays at a time:
 * a new "Hear it" or a stop ends the one that is playing. The sound is made by the listen route and kept as a file of the film.
 */
import { assetUrl, listenLine } from '../api';

/** The longest a "Hear it" plays, in seconds. A longer line is cut off at this point, and the sound is not changed. */
export const HEAR_MAX_SECONDS = 10;

let playing: { audio: HTMLAudioElement; timer: ReturnType<typeof setTimeout>; onEnd?: () => void } | null = null;
let latest = 0;

/** Ends the line that is playing, if any. */
export function stopHearing(): void {
  latest += 1;
  if (!playing) return;
  const done = playing;
  playing = null;
  clearTimeout(done.timer);
  done.audio.pause();
  done.onEnd?.();
}

/** Says a line, and plays it. Returns what happened in words a person can read. A newer call makes this one stop quietly. */
export async function hearLine(filmId: string, text: string, voice: string | null, onEnd?: () => void): Promise<{ ok: true } | { ok: false; detail: string } | { ok: false; stale: true }> {
  stopHearing();
  const mine = latest;
  const made = await listenLine(filmId, text, voice);
  if (mine !== latest) return { ok: false, stale: true };
  if (!made) return { ok: false, detail: 'The line could not be spoken. Check the voice in the film settings.' };
  const audio = new Audio(assetUrl(filmId, made.asset));
  const stop = () => stopHearing();
  const timer = setTimeout(stop, HEAR_MAX_SECONDS * 1000);
  playing = { audio, timer, onEnd };
  audio.addEventListener('ended', () => {
    if (playing?.audio === audio) stop();
  });
  try {
    await audio.play();
  } catch {
    if (playing?.audio === audio) stop();
    return { ok: false, detail: 'The line was made, but this window would not play it.' };
  }
  return { ok: true };
}
