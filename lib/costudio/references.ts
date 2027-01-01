/**
 * Which references a shot's next picture follows: the ones its picture or action names, or the only person it lists. Pure: no file,
 * no network, so the editor can say the same thing the picture rule does. Used by lib/costudio/prompt.ts and by the editor.
 */
import type { Project, Reference, Shot } from './types';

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

/** The references a shot's picture really names, in the project's order. A shot that names none keeps its only person or animal. */
export function referencesFor(project: Pick<Project, 'references'>, shot: Shot): Reference[] {
  const words = `${shot.picture} ${shot.action ?? ''}`;
  const named = project.references.filter((r) => namedIn(r, words));
  if (named.length > 0) return named;
  const listed = project.references.filter((r) => shot.references.includes(r.id) && r.kind === 'person');
  return listed.length === 1 ? listed : [];
}

/** The film's copy of a library entry: its name, kind and words. The picture is added by the server. */
export function referenceFromLibrary(entry: { id: string; kind: 'person' | 'place' | 'look'; name: string; look: string }): Reference {
  return { id: `lib-${entry.id}`, name: entry.name, kind: entry.kind === 'look' ? 'style' : entry.kind, look: entry.look, asset: null };
}

/** True when the shot's next picture will follow this reference, with the reference added to the shot and the film. */
export function followsNext(project: Pick<Project, 'references'>, shot: Shot, reference: Reference): boolean {
  const refs = project.references.some((r) => r.id === reference.id) ? project.references : [...project.references, reference];
  const next = { ...shot, references: shot.references.includes(reference.id) ? shot.references : [...shot.references, reference.id] };
  return referencesFor({ references: refs }, next).some((r) => r.id === reference.id);
}
