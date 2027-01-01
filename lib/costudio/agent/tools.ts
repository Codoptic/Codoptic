/**
 * The agent's tools for a film (five, with make_clips). Each takes few arguments and reads input forgivingly. The code decides the shape (shape.ts)
 * and every check (checks.ts); the model writes the words. A refusal says what to fix, in plain words, and saves nothing.
 */
import type { ToolSpec } from '@/lib/agent/providers/types';
import { apply, parseOps } from '../ops';
import type { ChangeOutcome } from '../store';
import { LIMITS, MUSIC_MOODS, type Format, type MusicMood, type Op, type Project } from '../types';
import { completeCast, type CastKind, type CastRef } from './cast';
import { pictureWords } from './pictures';
import { fitLine, fitOps } from './fit';
import { planReply } from './reply';
import { addTitleCards } from './titles';
import { localiseSpelling, plainName, spellingFor, type Spelling } from './wording';

/** How many times each repeated slot was asked again, per port (one turn). A repeat is dropped after the second ask. */
const repeatAsks = new WeakMap<object, Map<string, number>>();
const REPEAT = /^Shot (\d+) (says what|shows what) shot (\d+) already/;
import { checkFilm, type Draft, type DraftShot, type SlotInfo } from './checks';
import { isNarrated, silentRunAfter } from './narration';
import { nearlySameLine } from './repeats';
import type { Shape } from './shape';

/** What the tools need from the store. The route wires the real one; tests pass a memory one. */
export interface FilmPort {
  read(): Promise<Project | null>;
  create(input: { idea: string; title: string; purpose: string; audience: string; formats: Format[] }): Promise<Project>;
  remove(id: string): Promise<void>;
  change(ops: unknown): Promise<ChangeOutcome>;
  makeStills(shots: string[] | undefined): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }>;
  /** Makes moving clips of the shots given, or of the shots that have a picture when none are given. Optional: a route without it cannot make clips. */
  makeClips?(shots: string[] | undefined): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }>;
  /** The person's own words so far: the request and anything they said after it. */
  given(): string;
  /** Whether a picture maker is set up. Optional: a route that does not say leaves the reply silent about pictures. */
  pictureMaker?(): boolean | Promise<boolean>;
  /** Composes the film's music bed in a mood, or another version, or turns the music off. Optional: a route without it cannot change music. */
  setMusic?(choice: { mood?: MusicMood; off?: true }): Promise<ChangeOutcome>;
}

export interface FilmContext {
  /** The shape planned for the person's request. Needed to plan a film. */
  shape: Shape | null;
  /** Words a minute the voice speaks at. */
  rate: number;
  /** The person's request for this film, as it was first said. */
  request?: string;
}

export interface ToolOut {
  text: string;
  isError?: boolean;
}

const str = (v: unknown, max: number = LIMITS.words.picture): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const bad = (text: string): ToolOut => ({ text, isError: true });

export const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'read_film',
    description: 'Read the film as it is now: title, purpose, and each shot with its id, words and pictures. Use it before you change anything.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'plan_film',
    description: 'Make the film, once. Give a title, purpose, audience, look, and one entry per slot in the plan: name, picture (what it shows, no words), line (narration) and references.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        purpose: { type: 'string' },
        audience: { type: 'string' },
        look: { type: 'string' },
        references: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, kind: { type: 'string' }, look: { type: 'string' } } } },
        shots: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, picture: { type: 'string' }, line: { type: 'string' }, title: { type: 'string' }, references: { type: 'array', items: { type: 'string' } } } } },
      },
      required: ['title', 'shots'],
    },
  },
  {
    name: 'change_film',
    description: 'Change the film. ops: each an "op" (set_shot, add_shot, remove_shot, move_shot, duplicate_shot, set, set_reference, use_take, split_shot, trim_shot, set_poster). music: warm, bright, calm, driving, tender or off.',
    inputSchema: { type: 'object', properties: { ops: { type: 'array', items: { type: 'object' } }, music: { type: 'string' } } },
  },
  {
    name: 'make_stills',
    description: 'Make the pictures for shots that have none yet, or for the shot ids given. Free or local picture models only; they appear as they are ready.',
    inputSchema: { type: 'object', properties: { shots: { type: 'array', items: { type: 'string' } } } },
  },
  {
    name: 'make_clips',
    description: 'Make moving clips from pictures, only when the person asks for clips. For each shot: its id, and moves, one short sentence on what moves. Name only things its picture shows. Free on this Mac; slow.',
    inputSchema: { type: 'object', properties: { shots: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, moves: { type: 'string' } } } } } },
  },
];

function summary(p: Project): string {
  const lines = [`${p.title} (${p.formats.join(', ')}). Purpose: ${p.purpose || '-'}. Audience: ${p.audience || '-'}. Look: ${p.look || '-'}.`];
  for (const s of p.shots) {
    const pic = s.still ? 'picture chosen' : 'no picture yet';
    lines.push(`- ${s.id} "${s.name}" ${s.seconds}s ${s.move}${s.title ? ` title "${s.title.text}"` : ''} | ${s.picture} | line: ${s.line || '-'} | ${pic}`);
  }
  if (p.shots.length === 0) lines.push('No shots yet.');
  return lines.join('\n');
}

async function readFilm(port: FilmPort): Promise<ToolOut> {
  const p = await port.read();
  return p ? { text: summary(p) } : bad('There is no film yet. Plan it with plan_film.');
}

/** The film's words as the checks read them: pictures without words, names a person can read, and the person's spelling. */
function draftFrom(input: Record<string, unknown>, shape: Shape, shots: Array<Record<string, unknown>>, variant: Spelling, rate: number): Draft {
  const spell = (text: string) => localiseSpelling(text, variant);
  const draftShots: DraftShot[] = shots.map((raw, i) => {
    const slot = shape.shots[i]!;
    const picture = spell(pictureWords(str(raw.picture)).text);
    const title = slot.titleAllowed && str(raw.title, LIMITS.words.title) ? spell(str(raw.title, LIMITS.words.title)) : '';
    return {
      name: plainName(spell(str(raw.name, LIMITS.words.name)), picture, slot.index),
      picture,
      // A line too long for its shot is cut to whole sentences here, not refused (fit.ts).
      line: fitLine(spell(str(raw.line, LIMITS.words.line)), slot.seconds, rate),
      title: title ? { text: title, place: 'centre' as const } : null,
      seconds: slot.seconds,
      move: slot.move,
    };
  });
  return { kind: shape.kind, purpose: spell(str(input.purpose)), audience: spell(str(input.audience)), title: spell(str(input.title, LIMITS.words.name)), shots: draftShots };
}

async function planFilm(input: Record<string, unknown>, port: FilmPort, ctx: FilmContext): Promise<ToolOut> {
  // The start page makes the film first, with the length and shapes the person chose, and the agent plans into it. A film with
  // shots is changed with change_film, never planned again.
  const existing = await port.read();
  if (existing && existing.shots.length > 0) return bad('This film already has shots. Use change_film to change it.');
  if (!ctx.shape) return bad('The film has no plan yet. Ask the person what they want first.');
  const slots = ctx.shape.slots;
  const shots = Array.isArray(input.shots) ? (input.shots as Array<Record<string, unknown>>) : [];
  const slotInfo: SlotInfo[] = ctx.shape.shots.map((s) => ({ index: s.index, role: s.role, seconds: s.seconds, titleAllowed: s.titleAllowed, help: s.help }));
  const given = port.given();
  const narrated = isNarrated(given, ctx.shape.kind);
  if (shots.length !== slots.length) {
    // The count is named first, and the shots there are are checked too, so one refusal names every fault.
    const lines = slots.map((s) => `${s.index} (${s.role}): ${s.help}`).join('\n');
    const count = `Write ${slots.length} shots, one per slot, not ${shots.length}. The slots are:\n${lines}`;
    const part = shots.slice(0, slots.length);
    const more = part.length ? checkFilm(draftFrom(input, ctx.shape, part, spellingFor(given), ctx.rate), { given, rate: ctx.rate, slots: slotInfo, narrated }).problems : [];
    return bad(more.length ? `${count}\nAlso fix these in the shots you wrote:\n- ${more.join('\n- ')}` : count);
  }
  const draft = draftFrom(input, ctx.shape, shots, spellingFor(given), ctx.rate);
  addTitleCards(draft, given);
  const checked = checkFilm(draft, { given, rate: ctx.rate, slots: slotInfo, narrated });
  let problems = checked.problems;
  const dropped: number[] = [];
  const counts = repeatAsks.get(port) ?? new Map<string, number>();
  repeatAsks.set(port, counts);
  for (const p of checked.problems) {
    const m = REPEAT.exec(p);
    if (!m) continue;
    const key = `${p.includes('says what') ? 'line' : 'picture'}:${m[1]}`;
    const count = counts.get(key) ?? 0;
    if (count < 2) {
      counts.set(key, count + 1);
      continue;
    }
    // Asked twice already: a repeated line is dropped (a silent shot), a repeated picture is let through. In a told film a repeated
    // line is kept, unless it says the same thing as the earlier one and no two shots in a row would then be silent.
    if (key.startsWith('line')) {
      const i = Number(m[1]) - 1;
      const lines = draft.shots.map((x) => x.line);
      const dropIt = !narrated || (nearlySameLine(draft.shots[Number(m[3]) - 1]!.line, lines[i]!) && !silentRunAfter(lines, i));
      if (dropIt) {
        draft.shots[i]!.line = '';
        dropped.push(Number(m[1]));
      }
    }
    problems = problems.filter((x) => x !== p);
  }
  if (problems.length) return bad(`Fix these, then send plan_film again:\n- ${problems.join('\n- ')}`);

  const refs = (Array.isArray(input.references) ? input.references : []) as Array<Record<string, unknown>>;
  const modelRefs: CastRef[] = refs
    .map((r) => {
      const name = str(r.name, LIMITS.words.name);
      return { id: str(r.id, 40) || name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, kind: kindOf(str(r.kind, 20)), look: str(r.look) };
    })
    .filter((r) => r.name);
  // Code fills in the cast the model left out, and names the shots that show each one.
  const cast = completeCast(
    shots.map((raw, i) => ({ picture: draft.shots[i]!.picture, line: draft.shots[i]!.line, references: Array.isArray(raw.references) ? raw.references.map((x) => String(x)) : [] })),
    modelRefs,
  );
  const project = existing ?? (await port.create({ idea: ctx.request ?? given, title: draft.title || 'Untitled film', purpose: draft.purpose, audience: draft.audience, formats: ['16:9'] }));
  const ops: Op[] = [{ op: 'set', fields: { title: draft.title || project.title, purpose: draft.purpose, audience: draft.audience, look: str(input.look) } }];
  for (const r of cast.references) ops.push({ op: 'set_reference', reference: { id: r.id, name: r.name, kind: r.kind, look: r.look, asset: null } });
  shots.forEach((raw, i) => {
    const slot = slots[i]!;
    const d = draft.shots[i]!;
    ops.push({
      op: 'add_shot',
      shot: { name: d.name || `Shot ${slot.index}`, picture: d.picture, line: d.line, title: d.title, seconds: slot.seconds, move: ctx.shape!.shots[i]!.move, cut: ctx.shape!.shots[i]!.cut, references: cast.shotRefs[i] ?? [], scene: 'main' },
    });
  });
  const made = await port.change(ops);
  if (!made.ok) {
    // Only a film this plan made is taken away again. A film the start page made is the person's, and stays.
    if (!existing) await port.remove(project.id);
    return bad(made.error);
  }
  const total = draft.shots.reduce((sum, s) => sum + s.seconds, 0);
  const asks = [...checked.gaps, ...cast.asks];
  return { text: planReply({ title: draft.title || project.title, kind: draft.kind, shots: draft.shots.length, seconds: total, dropped, asks, pictureMaker: await port.pictureMaker?.() }) };
}

function kindOf(k: string): CastKind {
  const kind = k.toLowerCase();
  return (['person', 'product', 'place', 'style'].includes(kind) ? kind : 'person') as CastKind;
}

/** The film as the checks read it: its words, lengths and moves, with a title allowed on the first and last shot only. */
function draftOf(p: Project, kind: Shape['kind']): Draft {
  return {
    kind,
    purpose: p.purpose,
    audience: p.audience,
    title: p.title,
    shots: p.shots.map((s) => ({ name: s.name, picture: s.picture, line: s.line, title: s.title, seconds: s.seconds, move: s.move })),
  };
}

/** The music a change asks for: a mood, a new version, or off. Undefined when the change does not touch the music. */
function musicOf(raw: unknown): { mood?: MusicMood; off?: true } | 'another' | 'bad' | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const word = String(raw).trim().toLowerCase();
  if (/\b(off|no|none|silent|silence|mute|without)\b/.test(word)) return { off: true };
  if (/\b(another|new|again|other|different)\b/.test(word)) return 'another';
  const mood = (MUSIC_MOODS as readonly string[]).find((m) => word.includes(m));
  return mood ? { mood: mood as MusicMood } : 'bad';
}

async function changeFilm(input: Record<string, unknown>, port: FilmPort, ctx: FilmContext): Promise<ToolOut> {
  const current = await port.read();
  if (!current) return bad('There is no film yet. Plan it with plan_film.');
  const ops = Array.isArray(input.ops) ? input.ops : [];
  const music = musicOf(input.music);
  if (music === 'bad') return bad('Music is warm, bright, calm, driving or tender. Say another for a new version, or off for no music.');
  if (ops.length === 0 && music === undefined) return bad('Give ops, or music.');
  const changed: string[] = [];
  if (ops.length > 0) {
    // A line too long for its shot is cut to whole sentences first, so the change is not refused for its length (fit.ts).
    // The model may write a change flat ({op, id, line}) or with "fields", so it is read into one form before that.
    const read = parseOps(ops);
    if (!read.ok) return bad(read.error);
    const fitted = fitOps(read.ops, current, ctx.rate);
    const dry = apply(current, fitted);
    if (!dry.ok) return bad(dry.error);
    const kind = ctx.shape?.kind ?? 'explainer';
    const slotsOf = (p: Project): SlotInfo[] => p.shots.map((s, i, all) => ({ index: i + 1, role: 'detail', seconds: s.seconds, titleAllowed: i === 0 || i === all.length - 1, help: '' }));
    const given = port.given();
    const before = checkFilm(draftOf(current, kind), { given, rate: ctx.rate, slots: slotsOf(current) });
    const after = checkFilm(draftOf(dry.project, kind), { given, rate: ctx.rate, slots: slotsOf(dry.project) });
    // Only what this change adds is refused: a problem the film already had is not the change's to fix.
    const added = after.problems.filter((p) => !before.problems.includes(p));
    if (added.length) return bad(`Not saved. Fix these, then send change_film again:\n- ${added.join('\n- ')}`);
    const made = await port.change(fitted);
    if (!made.ok) return bad(made.error);
    changed.push(...made.changed);
  }
  if (music !== undefined) {
    if (!port.setMusic) return bad('The music cannot be changed here.');
    const choice = music === 'another' ? {} : music;
    const made = await port.setMusic(choice);
    if (!made.ok) return bad(made.error);
    changed.push('music');
  }
  // Shots are named by their number, as the person sees them. A shot that is gone has none.
  const after = (await port.read())?.shots ?? current.shots;
  const numbers = after.flatMap((s, i) => (changed.includes(s.id) ? [i + 1] : []));
  const names = [numbers.length ? `shot${numbers.length === 1 ? '' : 's'} ${numbers.join(', ')}` : '', changed.includes('music') ? 'the music' : ''].filter(Boolean).join(' and ');
  return { text: `Changed ${names || 'the film'}.` };
}

async function makeStills(input: Record<string, unknown>, port: FilmPort): Promise<ToolOut> {
  const shots = Array.isArray(input.shots) ? (input.shots as unknown[]).map((x) => String(x)) : undefined;
  const made = await port.makeStills(shots);
  if (!made.ok) return bad(made.error);
  return { text: `Making ${made.ids.length} picture${made.ids.length === 1 ? '' : 's'}. They appear as they are ready.` };
}

async function makeClips(input: Record<string, unknown>, port: FilmPort): Promise<ToolOut> {
  if (!port.makeClips) return bad('Clips cannot be made here.');
  // Each entry is a shot id, or an object with its id and what moves in it.
  const wanted = (Array.isArray(input.shots) ? (input.shots as unknown[]) : []).map((x) => {
    const entry = (x && typeof x === 'object' ? x : { id: x }) as Record<string, unknown>;
    return { id: String(entry.id ?? entry.shot ?? ''), moves: str(entry.moves ?? entry.action) };
  }).filter((x) => x.id);
  const moving = wanted.filter((x) => x.moves);
  if (moving.length > 0) {
    const saved = await port.change(moving.map((x) => ({ op: 'set_shot', id: x.id, fields: { action: x.moves } })));
    if (!saved.ok) return bad(saved.error);
  }
  const made = await port.makeClips(wanted.length > 0 ? wanted.map((x) => x.id) : undefined);
  if (!made.ok) return bad(made.error);
  return { text: `Making ${made.ids.length} clip${made.ids.length === 1 ? '' : 's'}. They appear as they are ready.` };
}

/** Runs one tool call. Unknown names and bad input come back as a plain line for the model to act on. */
export async function runFilmTool(name: string, input: Record<string, unknown>, port: FilmPort, ctx: FilmContext): Promise<ToolOut> {
  try {
    switch (name) {
      case 'read_film':
        return await readFilm(port);
      case 'plan_film':
        return await planFilm(input, port, ctx);
      case 'change_film':
        return await changeFilm(input, port, ctx);
      case 'make_stills':
        return await makeStills(input, port);
      case 'make_clips':
        return await makeClips(input, port);
      default:
        return bad(`There is no tool called ${name}. Use read_film, plan_film, change_film, make_stills or make_clips.`);
    }
  } catch (err) {
    // A fault in this code is not for the person or the model to read ("Cannot read properties of undefined").
    if (err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError) return bad('That did not work. Check the ids and fields, then send it again.');
    return bad(err instanceof Error ? err.message : 'That did not work. Try again.');
  }
}

