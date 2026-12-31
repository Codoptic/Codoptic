/**
 * The full words for one shot's picture, built by code so every picture of a film shares its look. Pure: no file, no network.
 * Order is fixed: the project's look, the references the shot uses (in the project's own order), the shot's picture, the
 * framing for the film's format, then the rule that no words are drawn. Words in a picture are drawn later by code, never here.
 */
import { createHash } from 'node:crypto';
import { type Format, type Project, type Shot } from './types';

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

/** The words for a still of a shot. The same project and shot always give the same words. */
export function pictureRequest(project: Project, shot: Shot, format: Format): PictureRequest {
  const used = project.references.filter((r) => shot.references.includes(r.id));
  const parts = [
    project.look.trim(),
    ...used.map((r) => r.look.trim()).filter(Boolean),
    shot.picture.trim(),
    framingFor(format),
    NO_WORDS,
  ].filter(Boolean);
  return { prompt: parts.join('. ').replace(/\.\./g, '.'), seed: seedFor(project.id) };
}
