/**
 * The full words for one shot's picture, built by code so every picture of a film shares its look. Pure: no file, no network.
 * Order is fixed: the shot's own picture first, then only the references its picture or action really names (each as one short
 * clause), then the light and time of the day, then the project's look, the framing for the film's format, and the rule that no
 * words are drawn. A reference is named when its head noun (the last word of its name), its id, or a word of its id is in the
 * shot's words. A place is described only when the picture names the place itself. Words in a picture are drawn later by code.
 */
import { createHash } from 'node:crypto';
import { type Format, type Project, type Reference, type Shot } from './types';
import { namesOf, referencesFor } from './references';
import { filmTimeFrom, lightLine } from './light';

export const NO_WORDS = 'No text, no letters, no signs. No words, letters or logos in the picture.';

const FRAMING: Record<Format, string> = {
  '16:9': 'wide landscape frame, subject in the lower third',
  '9:16': 'tall vertical frame, subject centred, room above for a title',
  '1:1': 'square frame, subject centred',
  '4:5': 'portrait frame, subject centred, room above for a title',
};

export function framingFor(format: Format): string {
  return FRAMING[format];
}

/** A whole number from the words of a project or a reference. The same words always give the same seed. */
export function seedFor(projectId: string, referenceId?: string): number {
  const key = referenceId === undefined ? `costudio:${projectId}` : `costudio:${projectId}:${referenceId}`;
  return createHash('sha256').update(key).digest().readUInt32BE(0) & 0x7fffffff;
}

export interface PictureRequest {
  prompt: string;
  /** The seed for the film's pictures. A route that takes one uses it so pictures stay alike. */
  seed: number;
}

/** One short clause that says what a named reference looks like: "The cat is a scruffy grey tabby". Empty when it has no look. */
function clauseOf(ref: Reference): string {
  const look = ref.look.trim().replace(/[.\s]+$/, '');
  if (!look) return '';
  const head = namesOf(ref)[0] ?? 'thing';
  return `The ${head} is ${look.charAt(0).toLowerCase()}${look.slice(1)}`;
}

/** The words for a still of a shot. The same project and shot always give the same words. */
export function pictureRequest(project: Project, shot: Shot, format: Format): PictureRequest {
  const picture = shot.picture.trim();
  const words = `${picture} ${shot.action ?? ''}`;
  const parts = [
    picture,
    ...referencesFor(project, shot).map(clauseOf).filter(Boolean),
    lightLine(words, filmTimeFrom(project.idea)),
    project.look.trim(),
    framingFor(format),
    NO_WORDS,
  ].filter(Boolean);
  return { prompt: parts.join('. ').replace(/\.\./g, '.'), seed: seedFor(project.id) };
}
