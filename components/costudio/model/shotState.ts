import type { Job, Shot, Take } from '@/lib/costudio/types';

export type PictureState = 'empty' | 'making' | 'failed' | 'ready' | 'older';

/** The take the film uses for this shot, if one is chosen. */
export function chosenStill(shot: Shot): Take | undefined {
  return shot.takes.find((t) => t.id === shot.still);
}

/**
 * What the shot card says about its picture: nothing yet, being made (with the job's own line), failed (with the job's reason),
 * ready, or older than its words. A job wins over the picture so the person sees what is happening now.
 */
export function pictureState(shot: Shot, jobs: Job[]): { state: PictureState; says: string } {
  // A clip job is shown by the clip, not by the picture: the picture's state is about the still only.
  const job = jobs.find((j) => j.kind !== 'clip' && j.shot === shot.id && (j.state === 'running' || j.state === 'waiting' || j.state === 'failed'));
  if (job && (job.state === 'running' || job.state === 'waiting')) return { state: 'making', says: job.says };
  if (job && job.state === 'failed') return { state: 'failed', says: job.says };
  // A clip in the film is the picture the person sees, so the still's words do not matter for the card.
  if (shot.clip && shot.takes.some((t) => t.id === shot.clip && t.kind === 'clip')) return { state: 'ready', says: 'Clip in film' };
  const still = chosenStill(shot);
  if (!still) return { state: 'empty', says: 'No picture yet' };
  if (still.prompt !== shot.picture) return { state: 'older', says: 'Words changed since this picture was made' };
  return { state: 'ready', says: 'Picture ready' };
}

/** The first words of a line for a short cut: eight words, then an ellipsis when there are more. */
export function firstWords(text: string, count = 8): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= count) return words.join(' ');
  return `${words.slice(0, count).join(' ')}…`;
}
