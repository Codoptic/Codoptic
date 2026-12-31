/**
 * The cast of a film: the people, animals, places and things that appear in two or more shots, each with one look in words,
 * so every picture of one of them draws the same one. The model is asked for a cast list; when it leaves one out, code finds
 * the nouns from a closed list of concrete things (never scenery such as fog or morning), names a character the narration
 * names by a role ("the captain"), and lifts the look from the first picture that shows it. Pure.
 */
import type { Reference } from '../types';

export type CastKind = Reference['kind'];
export interface CastShot { picture: string; line: string; references: string[] }
export interface CastRef { id: string; name: string; kind: CastKind; look: string }
export interface CastResult { references: CastRef[]; shotRefs: string[][]; asks: string[]; added: string[] }

const PEOPLE = ['captain', 'fisherman', 'keeper', 'sailor', 'skipper', 'baker', 'man', 'woman', 'girl', 'boy', 'child', 'kid', 'grandma', 'grandpa', 'grandmother', 'grandfather', 'mother', 'father', 'mum', 'dad', 'owner', 'chef', 'driver', 'pilot', 'farmer', 'teacher', 'nurse', 'doctor', 'friend', 'dancer', 'singer', 'founder', 'boss', 'lady', 'cat', 'dog', 'bird', 'fox', 'owl', 'horse', 'bear', 'rabbit', 'dragon', 'robot', 'fish'];
const PLACES = ['lighthouse', 'bakery', 'shop', 'cafe', 'kitchen', 'dock', 'harbour', 'harbor', 'house', 'home', 'school', 'office', 'studio', 'garden', 'bridge', 'tower', 'castle', 'cottage', 'hut', 'library'];
const PRODUCTS = ['boat', 'ship', 'car', 'van', 'bike', 'bus', 'train', 'tram', 'truck', 'plane', 'ferry', 'kayak', 'canoe', 'lantern', 'lamp', 'oven', 'counter', 'kettle', 'camera', 'phone', 'bag', 'hat', 'coat', 'jacket', 'cup', 'mug', 'table', 'bench', 'door'];
const TYPE = new Map<string, CastKind>([
  ...PEOPLE.map((n) => [n, 'person'] as const),
  ...PLACES.map((n) => [n, 'place'] as const),
  ...PRODUCTS.map((n) => [n, 'product'] as const),
]);
const MAX_ADDED = 6;
const MAX_REFS = 12;

/** The closed nouns found in a text, as their list form (boats -> boat). */
export function nounsIn(text: string): string[] {
  const found = new Set<string>();
  for (const tok of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    for (const noun of TYPE.keys()) if (tok === noun || tok === `${noun}s` || tok === `${noun}es`) found.add(noun);
  }
  return [...found];
}

/** The clause of a picture that names the noun: "A fluffy ginger cat sitting on a windowsill", not the whole sentence. */
function clauseWith(text: string, noun: string): string {
  const re = new RegExp(`\\b${noun}s?\\b`, 'i');
  const piece = text.split(/[,.;]|\s(?:and|with|while|as|on|in|at|under|over|inside)\s(?:a|an|the|his|her|its|their)?\s*/i).map((p) => p.trim()).find((p) => re.test(p));
  return (piece ?? '').replace(/\s+/g, ' ').slice(0, 240);
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function slug(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'ref';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

export function completeCast(shots: CastShot[], modelRefs: CastRef[]): CastResult {
  const shotNouns = shots.map((s) => new Set([...nounsIn(s.picture), ...nounsIn(s.line)]));

  // "Barnaby the cat" in a line: the cat's name is Barnaby.
  const alias = new Map<string, string>();
  for (const s of shots) {
    for (const m of s.line.matchAll(/\b([A-Z][a-z]+) the ([a-z]+)\b/g)) {
      const noun = m[2]!.toLowerCase();
      if (TYPE.has(noun) && !alias.has(noun)) alias.set(noun, m[1]!);
    }
  }
  // A person the narration names by a role: "The captain strained his eyes".
  const titled = new Set<string>();
  for (const s of shots) {
    for (const m of s.line.matchAll(/\b(?:the|an?|old|young|little|wise|brave|kind)\s+([a-z]+)\b/gi)) {
      const noun = m[1]!.toLowerCase();
      if (TYPE.get(noun) === 'person' || PEOPLE.includes(noun)) titled.add(noun);
    }
  }

  const covered = (noun: string) => modelRefs.some((r) => nounsIn(`${r.name} ${r.look}`).includes(noun));
  const candidates: Array<{ noun: string; at: number[] }> = [];
  for (const noun of TYPE.keys()) {
    if (covered(noun)) continue;
    const at = shots.map((_, i) => i).filter((i) => shotNouns[i]!.has(noun));
    if (at.length >= 2 || (at.length === 1 && titled.has(noun))) candidates.push({ noun, at });
  }
  candidates.sort((a, b) => b.at.length - a.at.length || a.at[0]! - b.at[0]!);
  const room = Math.min(MAX_ADDED, MAX_REFS - modelRefs.length);
  const picked = candidates.slice(0, Math.max(0, room));

  const taken = new Set(modelRefs.map((r) => r.id));
  const asks: string[] = [];
  const added: CastRef[] = [];
  for (const { noun, at } of picked) {
    const first = at.find((i) => clauseWith(shots[i]!.picture, noun)) ?? at[0]!;
    const look = clauseWith(shots[first]!.picture, noun) || shots[first]!.picture.trim().slice(0, 240);
    // A place or thing whose picture clause also names a person or animal is already drawn by that person’s look: leave it out.
    if (TYPE.get(noun) !== 'person' && nounsIn(look).some((n) => TYPE.get(n) === 'person')) continue;
    const name = alias.has(noun) ? `${alias.get(noun)} the ${noun}` : cap(noun);
    if (!look) asks.push(`What does the ${noun} look like?`);
    added.push({ id: slug(name, taken), name, kind: TYPE.get(noun)!, look });
  }

  const all = [...modelRefs, ...added];
  const shotRefs = shots.map((s, i) => {
    const ids = new Set(s.references.filter((id) => all.some((r) => r.id === id)));
    for (const r of all) {
      const nouns = nounsIn(`${r.name} ${r.look}`);
      if (nouns.some((n) => shotNouns[i]!.has(n))) ids.add(r.id);
    }
    return [...ids];
  });
  return { references: all, shotRefs, asks, added: added.map((r) => r.name) };
}
