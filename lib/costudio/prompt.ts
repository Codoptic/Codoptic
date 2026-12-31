/**
 * The full words for one shot's picture, built by code so every picture of a film shares its look. Pure: no file, no network.
 * Order is fixed: the shot's own picture first, then only the references its picture or action really names (each as one short
 * clause), then the light and time of the day, then the project's look, the framing for the film's format, and the rule that no
 * words are drawn. A reference is named when its head noun (the last word of its name), its id, or a word of its id is in the
 * shot's words. A place is described only when the picture names the place itself. Words in a picture are drawn later by code.
 */
import { createHash } from 'node:crypto';
import { type Format, type Project, type Reference, type Shot } from './types';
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

const SMALL_WORDS = new Set(['the', 'a', 'an', 'and', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'by', 'my', 'our', 'his', 'her', 'its', 'their']);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The words that name a reference in a picture: its head noun ("The Keeper's Cat" gives cat), its alias ("Barnaby the cat" gives barnaby), and its id when the id is one word. */
export function namesOf(ref: Reference): string[] {
  const name = ref.name.replace(/['’]s\b/g, '').trim();
  const alias = /^(\p{L}+)\s+the\s+\p{L}+$/iu.exec(name)?.[1];
  const head = (name.toLowerCase().match(/\p{L}+/gu) ?? []).at(-1);
  // A multi-word id ("the-keeper-s-cat") names nothing by itself: only a one-word id is a name.
  const idWords = ref.id.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !SMALL_WORDS.has(w) && !/^\d+$/.test(w));
  const idName = idWords.length === 1 ? idWords : [];
  const all: Array<string | undefined> = [head, alias?.toLowerCase(), ...idName];
  return [...new Set(all.filter((w): w is string => Boolean(w) && !SMALL_WORDS.has(w as string)))];
}

/** True when the shot's words name the reference by one of its names. */
export function namedIn(ref: Reference, words: string): boolean {
  const names = namesOf(ref);
  if (names.length === 0) return false;
  return new RegExp(`\\b(${names.map(escape).join('|')})(s|es)?\\b`, 'i').test(words);
}

/** One short clause that says what a named reference looks like: "The cat is a scruffy grey tabby". Empty when it has no look. */
function clauseOf(ref: Reference): string {
  const look = ref.look.trim().replace(/[.\s]+$/, '');
  if (!look) return '';
  const head = namesOf(ref)[0] ?? 'thing';
  return `The ${head} is ${look.charAt(0).toLowerCase()}${look.slice(1)}`;
}

/** The references a shot's picture really names, in the project's order. A shot that names none keeps its only person or animal. */
export function referencesFor(project: Project, shot: Shot): Reference[] {
  const words = `${shot.picture} ${shot.action ?? ''}`;
  const named = project.references.filter((r) => namedIn(r, words));
  if (named.length > 0) return named;
  const listed = project.references.filter((r) => shot.references.includes(r.id) && r.kind === 'person');
  return listed.length === 1 ? listed : [];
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
