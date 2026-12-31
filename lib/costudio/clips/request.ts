/**
 * The words, frames and size a clip is made from, worked out from the shot and its format. Pure: no file, no network. The words
 * follow what worked in the trial: the film's style, then who and what in one plain sentence each, what stays still, then the
 * camera ("Fixed camera."). They go through the same picture rules as still words (lib/media/safety.ts). Only what the still
 * shows is named: the still is the first frame of the clip.
 */
import { screenPrompt } from '@/lib/media/safety';
import { namesOf, referencesFor } from '../prompt';
import type { Format, Move, Project, Reference, Shot } from '../types';

/** The clip program's frame rate, and the frames it drops at the start because they are the still itself. */
export const CLIP_FPS = 24;
export const DROP_FRAMES = 4;
const MAX_FRAMES = 121;

const CAMERA: Record<Move, string> = {
  hold: 'Fixed camera.',
  push_in: 'The camera slowly pushes in.',
  pull_out: 'The camera slowly pulls out.',
  pan_left: 'The camera slowly pans left.',
  pan_right: 'The camera slowly pans right.',
  tilt_up: 'The camera slowly tilts up.',
  tilt_down: 'The camera slowly tilts down.',
};

/** The sizes the program makes. A 4:5 film is made in the closest portrait size. */
const SIZES: Record<Format, { width: number; height: number }> = {
  '16:9': { width: 832, height: 480 },
  '9:16': { width: 480, height: 832 },
  '1:1': { width: 640, height: 640 },
  '4:5': { width: 480, height: 832 },
};

export function sizeFor(format: Format): { width: number; height: number } {
  return SIZES[format];
}

/** The shot's length plus the dropped frames, as 4n+1 frames (the program's rule), at most 121. */
export function framesFor(seconds: number): number {
  const wanted = Math.round(seconds * CLIP_FPS) + DROP_FRAMES;
  const n = Math.max(2, Math.ceil((wanted - 1) / 4));
  return Math.min(MAX_FRAMES, 4 * n + 1);
}

const sentence = (text: string): string => `${text.replace(/[.\s]+$/, '')}.`;

/** One short clause that says what a named reference looks like: "The owner is woman, 50s, apron". Empty when it has no look. */
function clauseOf(ref: Reference): string {
  const look = ref.look.trim().replace(/[.\s]+$/, '');
  if (!look) return '';
  const head = namesOf(ref)[0] ?? 'thing';
  return `The ${head} is ${look.charAt(0).toLowerCase()}${look.slice(1)}`;
}

/** The words for a clip of one shot. Its picture is the still; these words say what moves and how the camera goes. */
export function clipWordsFor(project: Project, shot: Shot): string {
  const subject = (shot.action || shot.picture).trim();
  const people = referencesFor(project, shot).map(clauseOf).filter(Boolean).map(sentence);
  return [
    project.look.trim() ? sentence(project.look.trim()) : '',
    ...people,
    subject ? sentence(subject) : '',
    // Without words for what moves, a clip hardly moves at all. Nothing new is named: what the still does not show comes out badly drawn.
    shot.action.trim() ? 'The rest of the picture stays still.' : 'What is in the picture moves gently and naturally.',
    CAMERA[shot.move],
  ]
    .filter(Boolean)
    .join(' ');
}

export type ClipRequest =
  | { ok: true; prompt: string; width: number; height: number; frames: number; seconds: number }
  | { ok: false; says: string };

/** Everything the clip program needs for one shot in one format, or the plain reason it cannot be made. */
export function clipRequestFor(project: Project, shot: Shot, format: Format): ClipRequest {
  const prompt = clipWordsFor(project, shot);
  // A still is given with the words, so a person in it is not undressed and no real person is made to look real.
  const screen = screenPrompt(prompt, { references: 1 });
  if (!screen.ok) return { ok: false, says: screen.reason };
  const frames = framesFor(shot.seconds);
  return { ok: true, prompt, ...sizeFor(format), frames, seconds: (frames - DROP_FRAMES) / CLIP_FPS };
}
