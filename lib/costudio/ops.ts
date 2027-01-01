/**
 * The project's changes, pure. `apply` runs a list of changes on a project and returns the new project, or one plain sentence
 * that says what is wrong and how to put it right. Every successful list also returns an inverse list, so undo is a plain
 * change too. A model writes these changes, so the input is read forgivingly (parseOps) before any check.
 */
import { CUTS, FORMATS, LIMITS, MOVES, MUSIC_MOODS, TITLE_PLACES, type Cut, type Format, type Move, type Op, type Project, type Reference, type Shot, type ShotFields, type Take } from './types';
import { BREATH_SECONDS, estimateSpoken, place, type Spoken } from './timeline';

export interface ApplyOptions {
  /** Makes the id of a new shot, take or reference when none is given. Tests pass a counter. */
  newId?: () => string;
  /** Set by undo and redo, whose operations this module wrote: they may include remove_take, which the model cannot send. */
  internal?: boolean;
  /** A person may add a shot that has only a name and fill it in afterwards. The agent must say what the shot shows or says. */
  emptyShots?: boolean;
  /** The real spoken length of each shot's line, when the voice has made it. Without it, the estimate from the words is used. */
  spoken?: Spoken;
}

/** `resolved` is the same list with every new id written in, so that redo makes the same shots and takes again. */
export type ApplyResult = { ok: true; project: Project; inverse: Op[]; changed: string[]; resolved: Op[] } | { ok: false; error: string };
export type ParseResult = { ok: true; ops: Op[] } | { ok: false; error: string };

const OP_NAMES = ['add_shot', 'set_shot', 'move_shot', 'remove_shot', 'duplicate_shot', 'add_take', 'use_take', 'set_reference', 'remove_reference', 'split_shot', 'trim_shot', 'set_poster', 'set'] as const;
const ALIASES: Record<string, string> = {
  add: 'add_shot',
  new_shot: 'add_shot',
  insert_shot: 'add_shot',
  edit: 'set_shot',
  update: 'set_shot',
  update_shot: 'set_shot',
  edit_shot: 'set_shot',
  move: 'move_shot',
  delete: 'remove_shot',
  delete_shot: 'remove_shot',
  duplicate: 'duplicate_shot',
  copy_shot: 'duplicate_shot',
  set_project: 'set',
  edit_project: 'set',
  use: 'use_take',
  reference: 'set_reference',
  add_reference: 'set_reference',
  split: 'split_shot',
  cut_shot: 'split_shot',
  trim: 'trim_shot',
  set_start_picture: 'set_poster',
  poster: 'set_poster',
};
const SHOT_KEYS = ['name', 'scene', 'picture', 'action', 'references', 'line', 'title', 'seconds', 'move', 'cut', 'voice'] as const;
/** A voice name as say lists it: letters, spaces and a few marks. Names from the system list only (voice.ts). */
const VOICE_NAME = /^[A-Za-z][A-Za-z .()'-]{0,59}$/;
const PROJECT_KEYS = ['title', 'purpose', 'audience', 'formats', 'look', 'brand', 'voice', 'music', 'captions'] as const;

class Refuse extends Error {}
const refuse = (message: string): never => {
  throw new Refuse(message);
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const FONTS = ['Inter', 'Source Serif 4', 'JetBrains Mono'] as const;

function text(value: unknown, max: number, what: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return refuse(`${what} must be words, not a ${typeof value}.`);
  const trimmed = value.trim();
  if (trimmed.length > max) return refuse(`${what} is ${trimmed.length} characters. The most is ${max}: shorten it.`);
  return trimmed;
}

function seconds(value: unknown, label = 'the new shot'): number {
  const n = typeof value === 'string' ? Number.parseFloat(value.replace(/s$/i, '').trim()) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return refuse('The length must be a number of seconds, such as 4.');
  const rounded = Math.round(n * 10) / 10;
  if (rounded < LIMITS.shotSeconds.min || rounded > LIMITS.shotSeconds.max) {
    return refuse(`A shot is ${LIMITS.shotSeconds.min} to ${LIMITS.shotSeconds.max} seconds. Set "${label}" to a length in that range.`);
  }
  return rounded;
}

/** Lower case words with spaces or hyphens joined by underscores, so "Push In" and "push-in" both read as push_in. */
const word = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : String(value ?? ''));

function listOf(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.split(',').map((s) => s.trim()).filter(Boolean);
  return [value];
}

function titleOf(value: unknown): Shot['title'] {
  if (value === undefined) return undefined as unknown as Shot['title'];
  if (value === null || value === '') return null;
  const raw = typeof value === 'string' ? { text: value, place: 'centre' } : (value as { text?: unknown; place?: unknown });
  const body = text(raw.text, LIMITS.words.title, 'A title');
  if (!body) return null;
  const place = word(raw.place || 'centre');
  if (!(TITLE_PLACES as readonly string[]).includes(place)) return refuse('A title sits at the centre, the top or the bottom: use centre, upper or lower.');
  return { text: body, place: place as (typeof TITLE_PLACES)[number] };
}

/** Reads a shot's fields forgivingly and checks each one. Only the fields given are returned. */
function shotFields(input: Record<string, unknown>, project: Project, label?: string): ShotFields {
  const out: Record<string, unknown> = {};
  if ('name' in input) out.name = text(input.name, LIMITS.words.name, 'The shot name');
  if ('scene' in input) out.scene = text(input.scene, LIMITS.words.name, 'The scene');
  if ('picture' in input) out.picture = text(input.picture, LIMITS.words.picture, 'The picture');
  if ('action' in input) out.action = text(input.action, LIMITS.words.picture, 'The action');
  if ('line' in input) out.line = text(input.line, LIMITS.words.line, 'The narration');
  if ('title' in input) out.title = titleOf(input.title);
  if ('seconds' in input) out.seconds = seconds(input.seconds, label);
  if ('move' in input) {
    const move = word(input.move) as Move;
    if (!(MOVES as readonly string[]).includes(move)) refuse(`The camera move must be one of: ${MOVES.join(', ')}.`);
    out.move = move;
  }
  if ('voice' in input) {
    const raw = input.voice;
    if (raw === null || raw === undefined || raw === '') out.voice = null;
    else {
      const v = text(raw, 60, 'The voice');
      if (!VOICE_NAME.test(v)) refuse(`The voice "${v}" is not a voice this Mac has. Pick one from the voice list.`);
      out.voice = v;
    }
  }
  if ('cut' in input) {
    const cut = word(input.cut) as Cut;
    if (!(CUTS as readonly string[]).includes(cut)) refuse(`The cut must be one of: ${CUTS.join(', ')}.`);
    out.cut = cut;
  }
  if ('references' in input) {
    const refs = [...new Set(listOf(input.references).map((r) => String(r).trim()).filter(Boolean))];
    if (refs.length > LIMITS.references) refuse(`A shot can have at most ${LIMITS.references} references.`);
    for (const id of refs) {
      if (!project.references.some((r) => r.id === id)) refuse(`There is no reference "${id}". Add it first with set_reference, or remove it from the shot.`);
    }
    out.references = refs;
  }
  return out as ShotFields;
}

function projectFields(input: Record<string, unknown>): Partial<Project> {
  const out: Record<string, unknown> = {};
  if ('title' in input) out.title = text(input.title, LIMITS.words.name, 'The title');
  if ('purpose' in input) out.purpose = text(input.purpose, LIMITS.words.line, 'The purpose');
  if ('audience' in input) out.audience = text(input.audience, LIMITS.words.line, 'The audience');
  if ('look' in input) out.look = text(input.look, LIMITS.words.picture, 'The look');
  if ('formats' in input) {
    const formats = [...new Set(listOf(input.formats).map((f) => String(f).trim()))];
    if (formats.length === 0) refuse(`Pick at least one format: ${FORMATS.join(', ')}.`);
    for (const f of formats) if (!(FORMATS as readonly string[]).includes(f)) refuse(`The format "${f}" is not one of: ${FORMATS.join(', ')}.`);
    out.formats = formats as Format[];
  }
  if ('brand' in input) {
    const b = { ...(input.brand as Record<string, unknown>) };
    for (const key of ['ink', 'paper', 'accent'] as const) {
      if (key in b && (typeof b[key] !== 'string' || !HEX.test(b[key] as string))) refuse('A colour is a # and six hex digits, such as #0ea5e9.');
    }
    if ('font' in b && !(FONTS as readonly string[]).includes(String(b.font))) refuse(`The font must be one of: ${FONTS.join(', ')}.`);
    out.brand = b;
  }
  if ('voice' in input) {
    const v: Record<string, unknown> = { ...(input.voice as Record<string, unknown>) };
    if ('rate' in v) {
      const rate = Number(v.rate);
      if (!Number.isFinite(rate) || rate < 120 || rate > 220) refuse('The voice rate is 120 to 220 words a minute.');
      v.rate = rate;
    }
    out.voice = v;
  }
  if ('music' in input) {
    const m = { ...(input.music as Record<string, unknown>) };
    if ('level' in m && (Number(m.level) < 0 || Number(m.level) > 1)) refuse('The music level is 0 to 1.');
    if ('made' in m && m.made !== null) {
      const made = m.made as Record<string, unknown>;
      if (!(MUSIC_MOODS as readonly string[]).includes(String(made.mood))) refuse('The music mood is warm, bright, calm, driving or tender.');
      if (!Number.isInteger(made.seed)) refuse('The music seed is a whole number.');
      if (!(Number(made.seconds) > 0) || Number(made.seconds) > 600) refuse('The music length is 0 to 600 seconds.');
    }
    out.music = m;
  }
  if ('captions' in input) out.captions = input.captions;
  if (out.voice && 'level' in (out.voice as object)) {
    const level = Number((out.voice as { level: unknown }).level);
    if (!Number.isFinite(level) || level < LIMITS.level.min || level > LIMITS.level.max) refuse('The voice level is 0 to 2: 1 is the level the voice was made at.');
  }
  if (out.music && 'under' in (out.music as object)) {
    const under = Number((out.music as { under: unknown }).under);
    if (!Number.isFinite(under) || under < LIMITS.level.min || under > LIMITS.level.max) refuse('Music under voice is 0 to 2: 1 is the usual level.');
  }
  return out as Partial<Project>;
}

/** The shot a change names: its id, or its place from 1 when the id is a number such as "2". */
function locate(project: Project, raw: unknown): number {
  const id = String(raw ?? '').trim();
  const byId = project.shots.findIndex((s) => s.id === id);
  if (byId >= 0) return byId;
  const n = /^(?:shot\s*)?(\d+)$/i.exec(id);
  if (n && Number(n[1]) >= 1 && Number(n[1]) <= project.shots.length) return Number(n[1]) - 1;
  if (project.shots.length === 0) return refuse('The film has no shots yet. Add one first.');
  return refuse(`There is no shot "${id}". The shots are 1 to ${project.shots.length}: ${project.shots.map((s) => s.id).join(', ')}.`);
}

function position(raw: unknown, count: number): number {
  const n = typeof raw === 'string' ? Number.parseInt(raw, 10) : Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > count) return refuse(`Position ${String(raw)} is outside the film: it has ${count} shot${count === 1 ? '' : 's'}, numbered 1 to ${count}.`);
  return n - 1;
}

function runtimeSeconds(shots: Shot[]): number {
  return shots.reduce((sum, s) => sum + s.seconds, 0);
}

function minutesAndSeconds(total: number): string {
  const m = Math.floor(total / 60);
  const s = Math.round(total - m * 60);
  const minutes = `${m} minute${m === 1 ? '' : 's'}`;
  return s === 0 ? minutes : `${minutes} ${s} second${s === 1 ? '' : 's'}`;
}

/** Makes the list of changes into the internal form: names fixed, aliases resolved, inline fields gathered. */
export function parseOps(raw: unknown, internal = false): ParseResult {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : null;
  if (!list) return { ok: false, error: 'The changes must be a list of changes, each with an "op" name.' };
  const ops: Op[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'Each change must be an object with an "op" name.' };
    const rec = item as Record<string, unknown>;
    if (internal && rec.op === 'remove_take') {
      ops.push({ op: 'remove_take', shot: String(rec.shot ?? ''), take: String(rec.take ?? '') });
      continue;
    }
    if (internal && rec.op === 'put_shot') {
      if (!rec.shot || typeof rec.shot !== 'object') return { ok: false, error: 'A shot to put back is missing.' };
      ops.push({ op: 'put_shot', shot: rec.shot as Shot, ...(rec.at !== undefined ? { at: Number(rec.at) } : {}) });
      continue;
    }
    if (internal && rec.op === 'put_poster') {
      // A start picture of none (null) is put back as none; only a missing one (undefined) removes the picture.
      ops.push({ op: 'put_poster', poster: rec.poster === undefined ? undefined : (rec.poster as { shot: string; at: number } | null) });
      continue;
    }
    const name = ALIASES[word(rec.op)] ?? word(rec.op);
    if (!(OP_NAMES as readonly string[]).includes(name)) {
      return { ok: false, error: `I do not know the change "${String(rec.op)}". Use ${OP_NAMES.slice(0, -1).join(', ')} or set.` };
    }
    const inline = (keys: readonly string[]) => {
      const fields: Record<string, unknown> = { ...((rec.fields as Record<string, unknown>) ?? {}) };
      for (const k of keys) if (k in rec && !(k in fields)) fields[k] = rec[k];
      return fields;
    };
    switch (name) {
      case 'add_shot':
        ops.push({ op: 'add_shot', shot: { ...((rec.shot as object) ?? inline(SHOT_KEYS)) } as ShotFields & { id?: string }, ...(rec.at !== undefined ? { at: Number(rec.at) } : {}) });
        break;
      case 'set_shot':
        ops.push({ op: 'set_shot', id: String(rec.id ?? rec.shot ?? ''), fields: inline(SHOT_KEYS) as ShotFields });
        break;
      case 'move_shot':
        ops.push({ op: 'move_shot', id: String(rec.id ?? rec.shot ?? ''), to: Number(rec.to ?? rec.at ?? rec.position) });
        break;
      case 'remove_shot':
        ops.push({ op: 'remove_shot', id: String(rec.id ?? rec.shot ?? '') });
        break;
      case 'duplicate_shot':
        ops.push({ op: 'duplicate_shot', id: String(rec.id ?? rec.shot ?? ''), ...(internal && typeof rec.into === 'string' ? { into: rec.into } : {}) });
        break;
      case 'add_take':
        ops.push({ op: 'add_take', shot: String(rec.shot ?? rec.id ?? ''), take: rec.take as Take, ...(rec.use !== undefined ? { use: Boolean(rec.use) } : {}) });
        break;
      case 'use_take':
        ops.push({ op: 'use_take', shot: String(rec.shot ?? rec.id ?? ''), take: rec.take === null || rec.take === undefined ? null : String(rec.take), kind: rec.kind === 'clip' ? 'clip' : 'still' });
        break;
      case 'set_reference':
        ops.push({ op: 'set_reference', reference: { ...((rec.reference as object) ?? inline(['id', 'name', 'kind', 'look', 'asset'])) } as Reference });
        break;
      case 'remove_reference':
        ops.push({ op: 'remove_reference', id: String(rec.id ?? '') });
        break;
      case 'set':
        ops.push({ op: 'set', fields: { ...((rec.fields as object) ?? inline(PROJECT_KEYS)) }, ...(internal && rec.exact === true ? { exact: true } : {}) });
        break;
      case 'split_shot':
        ops.push({ op: 'split_shot', id: String(rec.id ?? rec.shot ?? ''), at: Number(rec.at ?? rec.seconds), ...(internal && typeof rec.into === 'string' ? { into: rec.into } : {}) });
        break;
      case 'trim_shot':
        ops.push({ op: 'trim_shot', id: String(rec.id ?? rec.shot ?? ''), from: Number(rec.from ?? 0), to: Number(rec.to ?? rec.seconds) });
        break;
      case 'set_poster':
        ops.push({ op: 'set_poster', shot: rec.shot === null || rec.shot === undefined ? null : String(rec.shot), at: Number(rec.at ?? 0) });
        break;
    }
  }
  return { ok: true, ops };
}

/** Whether a take was made from words the shot no longer has. The take stays and can still be used. */
export function isStale(shot: Shot, take: Take): boolean {
  const words = take.kind === 'clip' ? `${shot.picture}\n${shot.action}` : shot.picture;
  return take.prompt.trim() !== words.trim();
}

/** Runs a list of changes in order. Either all of them apply, or none does and one sentence says why. */
export function apply(input: Project, rawOps: unknown, options: ApplyOptions = {}): ApplyResult {
  const parsed = Array.isArray(rawOps) || (rawOps && typeof rawOps === 'object') ? parseOps(rawOps, options.internal) : ({ ok: false, error: 'The changes must be a list.' } as const);
  if (!parsed.ok) return parsed;
  const newId = options.newId ?? (() => Math.random().toString(36).slice(2, 10));
  let project: Project = { ...input, shots: input.shots.map((s) => ({ ...s, takes: [...s.takes], references: [...s.references] })), references: [...input.references] };
  const inverse: Op[] = [];
  const changed: string[] = [];
  const resolved: Op[] = [];
  try {
    for (const op of parsed.ops) {
      const step = runOp(project, op, newId, options.spoken ?? {}, options.emptyShots === true || options.internal === true);
      project = step.project;
      inverse.unshift(...step.inverse);
      resolved.push(step.resolved ?? op);
      changed.push(...step.changed);
      if (runtimeSeconds(project.shots) > LIMITS.filmSeconds) {
        refuse(`The film would run ${minutesAndSeconds(runtimeSeconds(project.shots))}. The most is ${minutesAndSeconds(LIMITS.filmSeconds)}: shorten a shot or remove one.`);
      }
      if (project.shots.length > LIMITS.shots) refuse(`The film has ${project.shots.length} shots. The most is ${LIMITS.shots}.`);
    }
  } catch (err) {
    if (err instanceof Refuse) return { ok: false, error: err.message };
    throw err;
  }
  return { ok: true, project: { ...project, rev: input.rev + 1, updatedAt: Date.now() }, inverse, changed: [...new Set(changed)], resolved };
}

interface Step {
  project: Project;
  inverse: Op[];
  changed: string[];
  /** The change with its new ids written in, when it made any. */
  resolved?: Op;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function withShots(project: Project, shots: Shot[]): Project {
  return { ...project, shots };
}

function runOp(project: Project, op: Op, newId: () => string, spoken: Spoken, emptyShots = false): Step {
  switch (op.op) {
    case 'set': {
      // Undo puts back what was there before, including a field that was absent (undefined drops out of the saved JSON).
      const fields = op.exact ? ({ ...op.fields } as Partial<Project>) : projectFields(op.fields as Record<string, unknown>);
      const prior: Record<string, unknown> = {};
      for (const key of Object.keys(fields) as (keyof Project)[]) prior[key] = project[key];
      // Object fields merge: a change of the accent colour keeps the ink and the font. Undo (exact) puts each field back whole.
      const merged: Record<string, unknown> = { ...fields };
      if (!op.exact) {
        for (const key of ['brand', 'voice', 'music', 'captions'] as const) {
          if (key in fields && typeof fields[key] === 'object' && fields[key] !== null) merged[key] = { ...(project[key] as object), ...(fields[key] as object) };
        }
      }
      const next = { ...project, ...merged } as Project;
      return { project: next, inverse: [{ op: 'set', exact: true, fields: prior as Parameters<typeof projectFields>[0] }], changed: [] };
    }
    case 'put_poster': {
      const prior = project.poster;
      const next = { ...project } as Project;
      if (op.poster === undefined) delete next.poster;
      else next.poster = op.poster;
      return { project: next, inverse: [{ op: 'put_poster', poster: prior }], changed: [] };
    }
    case 'set_poster': {
      const prior = project.poster;
      const back: Op = { op: 'put_poster', poster: prior };
      if (op.shot === null) {
        const next = { ...project, poster: null } as Project;
        return { project: next, inverse: [back], changed: [] };
      }
      const index = locate(project, op.shot);
      const shot = project.shots[index]!;
      const at = Number(op.at);
      if (!Number.isFinite(at) || at < 0) refuse('The start picture is at 0 seconds or later.');
      if (!shot.still && !shot.clip) refuse(`Shot "${shot.id}" has no picture yet, so it cannot start the film.`);
      if (at > shot.seconds) refuse(`Shot "${shot.id}" is ${shot.seconds} s long: the start picture is at 0 to ${shot.seconds} s.`);
      return { project: { ...project, poster: { shot: shot.id, at: round1(at) } }, inverse: [back], changed: [shot.id] };
    }
    case 'put_shot': {
      const index = project.shots.findIndex((s) => s.id === op.shot.id);
      const shots = [...project.shots];
      let prior: Shot | null = null;
      if (index >= 0) {
        prior = project.shots[index]!;
        shots[index] = op.shot;
      } else {
        const at = Math.min(shots.length, Math.max(0, op.at ?? shots.length));
        shots.splice(at, 0, op.shot);
      }
      const inverse: Op[] = prior ? [{ op: 'put_shot', shot: prior, at: index }] : [{ op: 'remove_shot', id: op.shot.id }];
      return { project: withShots(project, shots), inverse, changed: [op.shot.id] };
    }
    case 'split_shot': {
      const index = locate(project, op.id);
      const shot = project.shots[index]!;
      // The person sees the placed length (a line may have made the shot longer), so the split is made on that length.
      const plan = place(project, spoken);
      const visible = plan.placed[index]!.seconds;
      const at = round1(Number(op.at));
      if (!Number.isFinite(at) || at < LIMITS.shotSeconds.min || visible - at < LIMITS.shotSeconds.min) {
        refuse(`A split needs at least ${LIMITS.shotSeconds.min} s on each side. Shot "${shot.id}" is ${visible} s long: split it between ${LIMITS.shotSeconds.min} and ${round1(visible - LIMITS.shotSeconds.min)} s.`);
      }
      const id = op.into ?? newId();
      const takeIds = new Map<string, string>();
      const takes = shot.takes.map((t) => {
        const tid = `${id}.${t.id}`;
        takeIds.set(t.id, tid);
        // The clip the second half plays starts where the first half stops; any other clip starts at 0 when it is chosen.
        const isClip = t.id === shot.clip && t.kind === 'clip';
        return isClip ? { ...t, id: tid, trimFrom: round1((t.trimFrom ?? 0) + at) } : { ...t, id: tid };
      });
      const hasLine = shot.line.trim() !== '';
      const of = shot.part?.of ?? visible;
      const offset = shot.part?.offset ?? 0;
      // The first half keeps the line. Its line may run on into the second half only; the second half is silent.
      const first: Shot = { ...shot, seconds: at, part: { offset, of } };
      if (hasLine) first.carry = id;
      else delete first.carry;
      const second: Shot = {
        ...shot,
        id,
        name: `${shot.name} (2)`.slice(0, LIMITS.words.name),
        // Not rounded to a tenth: the shot's placed length can have hundredths in it (a line plus its breath), and a rounded second half
        // would move every later shot.
        seconds: Math.round((visible - at) * 1e6) / 1e6,
        line: '',
        title: null,
        voice: null,
        references: [...shot.references],
        takes,
        still: shot.still ? takeIds.get(shot.still) ?? null : null,
        clip: shot.clip ? takeIds.get(shot.clip) ?? null : null,
        part: { offset: round1(offset + at), of },
      };
      delete second.carry;
      const shots = [...project.shots];
      shots[index] = first;
      shots.splice(index + 1, 0, second);
      // A start picture past the cut moves to the second half with it.
      const poster = project.poster;
      let next: Project = withShots(project, shots);
      const inverse: Op[] = [{ op: 'remove_shot', id }, { op: 'put_shot', shot, at: index }];
      if (poster && poster.shot === shot.id && poster.at >= at) {
        next = { ...next, poster: { shot: id, at: round1(poster.at - at) } };
        inverse.push({ op: 'put_poster', poster });
      }
      // A split must change nothing else: the film's length, and where every other shot and line starts.
      const after = place(next, spoken);
      const same = (a: number, b: number) => Math.abs(a - b) < 1e-4;
      const moved = after.total !== plan.total || project.shots.some((x, k) => {
        if (k === index) return false;
        const a = plan.placed[k]!;
        const b = after.placed[k < index ? k : k + 1]!;
        return !same(a.start, b.start) || !same(a.seconds, b.seconds) || (a.speech !== undefined || b.speech !== undefined ? !same(a.speech ?? -1, b.speech ?? -1) : false);
      }) || !same(after.placed[index]!.start, plan.placed[index]!.start);
      if (moved) refuse(`Splitting shot "${shot.id}" here would move a later shot or line. Split it somewhere else, or shorten the line first.`);
      return { project: next, inverse, changed: [shot.id, id], resolved: { ...op, into: id } };
    }
    case 'trim_shot': {
      const index = locate(project, op.id);
      const shot = project.shots[index]!;
      const from = round1(Number(op.from));
      const to = round1(Number(op.to));
      const clip = shot.clip ? shot.takes.find((t) => t.id === shot.clip) : undefined;
      if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0) refuse('A trim needs a start and an end in seconds, the start at 0 or later.');
      if (!clip && from !== 0) refuse(`Shot "${shot.id}" is a still: only its end can be trimmed, so its start stays at 0.`);
      if (to <= from) refuse('The end of a shot must come after its start.');
      const length = round1(to - from);
      if (length < LIMITS.shotSeconds.min || length > LIMITS.shotSeconds.max) {
        refuse(`A shot is ${LIMITS.shotSeconds.min} to ${LIMITS.shotSeconds.max} seconds. Trim it to a length in that range.`);
      }
      if (clip && clip.seconds !== undefined && to > clip.seconds + 1e-6) {
        refuse(`The clip is ${clip.seconds} s long, so it cannot end at ${to} s.`);
      }
      const line = shot.line.trim();
      if (line && !shot.carry) {
        const need = round1((spoken[shot.id]?.seconds ?? estimateSpoken(line, project.voice.rate)) + BREATH_SECONDS);
        if (length < need) refuse(`The voice needs ${need} s for this line. Make the shot at least ${need} s, or change the line.`);
      }
      // The in-point belongs to the clip: a still has none, and a later clip starts at 0.
      const takes = clip ? shot.takes.map((t) => (t.id === clip.id ? { ...t, trimFrom: from } : t)) : shot.takes;
      const updated: Shot = { ...shot, seconds: length, takes };
      const shots = [...project.shots];
      shots[index] = updated;
      // A start picture that sits past the new end is brought back inside the shot.
      const clamped = project.poster?.shot === shot.id && project.poster.at > length ? { ...project, poster: { shot: shot.id, at: length } } : project;
      const inverse: Op[] = [{ op: 'put_shot', shot, at: index }];
      if (clamped !== project) inverse.push({ op: 'put_poster', poster: project.poster });
      return { project: withShots(clamped, shots), inverse, changed: [shot.id] };
    }
    case 'add_shot': {
      const raw = { ...(op.shot as Record<string, unknown>) };
      const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : newId();
      if (project.shots.some((s) => s.id === id)) refuse(`A shot named "${id}" already exists. Give the new shot another id.`);
      const fields = shotFields(raw, project, id);
      if (!fields.picture && !fields.line && !emptyShots) refuse('Give the new shot a picture or a line to say.');
      if (project.shots.length >= LIMITS.shots) refuse(`The film already has ${LIMITS.shots} shots, the most.`);
      const at = op.at === undefined ? project.shots.length : position(op.at, project.shots.length + 1);
      const shot: Shot = {
        id,
        name: fields.name ?? '',
        scene: fields.scene ?? '',
        picture: fields.picture ?? '',
        action: fields.action ?? '',
        references: fields.references ?? [],
        line: fields.line ?? '',
        title: fields.title ?? null,
        seconds: fields.seconds ?? 4,
        move: fields.move ?? 'hold',
        cut: fields.cut ?? 'cut',
        takes: [],
        still: null,
        clip: null,
      };
      const shots = [...project.shots];
      shots.splice(at, 0, shot);
      return { project: withShots(project, shots), inverse: [{ op: 'remove_shot', id }], changed: [id], resolved: { ...op, shot: { ...op.shot, id } } };
    }
    case 'set_shot': {
      const index = locate(project, op.id);
      const shot = project.shots[index]!;
      const fields = shotFields(op.fields as Record<string, unknown>, project, shot.id);
      if (fields.picture === '' && !(fields.line ?? shot.line)) refuse(`Shot "${shot.id}" needs a picture or a line to say.`);
      const updated: Shot = { ...shot, ...fields } as Shot;
      // A changed line is a new line: it no longer runs on into the next shot.
      if ('line' in fields && fields.line !== shot.line) delete updated.carry;
      const shots = [...project.shots];
      shots[index] = updated;
      return { project: withShots(project, shots), inverse: [{ op: 'put_shot', shot, at: index }], changed: [shot.id] };
    }
    case 'move_shot': {
      const from = locate(project, op.id);
      const to = position(op.to, project.shots.length);
      const shots = [...project.shots];
      const [moved] = shots.splice(from, 1);
      shots.splice(to, 0, moved!);
      return { project: withShots(project, shots), inverse: [{ op: 'move_shot', id: moved!.id, to: from + 1 }], changed: [moved!.id] };
    }
    case 'remove_shot': {
      const index = locate(project, op.id);
      const shot = project.shots[index]!;
      const shots = project.shots.filter((_, i) => i !== index);
      // Undo puts the whole shot back at its place, with its takes, voice and trim.
      const restore: Op[] = [{ op: 'put_shot', shot, at: index }];
      let next: Project = withShots(project, shots);
      // A start picture on a removed shot is taken away with it; undo gives it back.
      if (project.poster && project.poster.shot === shot.id) {
        restore.push({ op: 'put_poster', poster: project.poster });
        next = { ...next, poster: null };
      }
      return { project: next, inverse: restore, changed: [shot.id] };
    }
    case 'duplicate_shot': {
      const index = locate(project, op.id);
      const shot = project.shots[index]!;
      const id = op.into ?? newId();
      const takeIds = new Map<string, string>();
      const takes = shot.takes.map((t) => {
        // A copy's takes are named from the copy, so redo names them the same way.
        const tid = `${id}.${t.id}`;
        takeIds.set(t.id, tid);
        return { ...t, id: tid };
      });
      const copy: Shot = {
        ...shot,
        carry: undefined,
        id,
        name: `${shot.name} (copy)`.slice(0, LIMITS.words.name),
        references: [...shot.references],
        takes,
        still: shot.still ? takeIds.get(shot.still) ?? null : null,
        clip: shot.clip ? takeIds.get(shot.clip) ?? null : null,
      };
      const shots = [...project.shots];
      shots.splice(index + 1, 0, copy);
      return { project: withShots(project, shots), inverse: [{ op: 'remove_shot', id }], changed: [id], resolved: { ...op, into: id } };
    }
    case 'add_take': {
      const index = locate(project, op.shot);
      const shot = project.shots[index]!;
      const t = op.take as Take;
      if (!t || typeof t !== 'object') refuse('A take needs a picture or clip file.');
      const id = t.id || newId();
      if (shot.takes.some((x) => x.id === id)) refuse(`Shot "${shot.id}" already has a take "${id}".`);
      if (shot.takes.length >= LIMITS.takes) refuse(`Shot "${shot.id}" has ${LIMITS.takes} takes, the most. Remove an old one first.`);
      const take: Take = { ...t, id };
      const updated: Shot = { ...shot, takes: [...shot.takes, take] };
      const inverse: Op[] = [];
      if (op.use) {
        if (take.kind === 'clip') updated.clip = id;
        else updated.still = id;
      }
      const prior = take.kind === 'clip' ? shot.clip : shot.still;
      // A take is never deleted from a shot by a person or the model: the history of takes is kept. Undo puts the choice back,
      // then takes the new take off the shot, as if it was never added. Its media file is not touched.
      inverse.push({ op: 'use_take', shot: shot.id, take: prior, kind: take.kind === 'clip' ? 'clip' : 'still' });
      inverse.push({ op: 'remove_take', shot: shot.id, take: id });
      const shots = [...project.shots];
      shots[index] = updated;
      return { project: withShots(project, shots), inverse, changed: [shot.id], resolved: { ...op, take: { ...t, id } } };
    }
    case 'remove_take': {
      const index = locate(project, op.shot);
      const shot = project.shots[index]!;
      const t = shot.takes.find((x) => x.id === op.take);
      if (!t) return { project, inverse: [], changed: [] };
      if (shot.still === op.take || shot.clip === op.take) refuse(`Take "${op.take}" is in use on shot "${shot.id}". Choose another take first.`);
      const updated: Shot = { ...shot, takes: shot.takes.filter((x) => x.id !== op.take) };
      const shots = [...project.shots];
      shots[index] = updated;
      return { project: withShots(project, shots), inverse: [{ op: 'add_take', shot: shot.id, take: t }], changed: [shot.id] };
    }
    case 'use_take': {
      const index = locate(project, op.shot);
      const shot = project.shots[index]!;
      if (op.take !== null) {
        const t = shot.takes.find((x) => x.id === op.take);
        if (!t) refuse(`Shot "${shot.id}" has no take "${op.take}". Its takes are: ${shot.takes.map((x) => x.id).join(', ') || 'none yet'}.`);
        if (t!.kind !== op.kind) refuse(`Take "${op.take}" is a ${t!.kind}, not a ${op.kind}.`);
      }
      const prior = op.kind === 'clip' ? shot.clip : shot.still;
      const updated: Shot = op.kind === 'clip' ? { ...shot, clip: op.take } : { ...shot, still: op.take };
      const shots = [...project.shots];
      shots[index] = updated;
      return { project: withShots(project, shots), inverse: [{ op: 'use_take', shot: shot.id, take: prior, kind: op.kind }], changed: [shot.id] };
    }
    case 'set_reference': {
      const r = op.reference as Reference;
      const id = (r.id ?? '').trim() || newId();
      const name = text(r.name, LIMITS.words.name, 'The reference name');
      if (!name) refuse('Give the reference a name, such as "The owner".');
      const kind = (r.kind ?? 'person') as Reference['kind'];
      if (!['person', 'product', 'place', 'style'].includes(kind)) refuse('A reference is a person, product, place or style.');
      const look = text(r.look, LIMITS.words.picture, 'The look of the reference');
      const existing = project.references.find((x) => x.id === id);
      if (!existing && project.references.length >= LIMITS.references) refuse(`The film has ${LIMITS.references} references, the most.`);
      const next: Reference = { id, name, kind, look, asset: r.asset ?? existing?.asset ?? null };
      const references = existing ? project.references.map((x) => (x.id === id ? next : x)) : [...project.references, next];
      const inverse: Op[] = existing ? [{ op: 'set_reference', reference: existing }] : [{ op: 'remove_reference', id }];
      return { project: { ...project, references }, inverse, changed: [], resolved: { ...op, reference: next } };
    }
    case 'remove_reference': {
      const existing = project.references.find((x) => x.id === op.id);
      if (!existing) refuse(`There is no reference "${op.id}".`);
      const shots = project.shots.map((s) => (s.references.includes(op.id) ? { ...s, references: s.references.filter((r) => r !== op.id) } : s));
      const cut = project.shots.filter((s) => s.references.includes(op.id)).map((s) => s.id);
      const inverse: Op[] = [{ op: 'set_reference', reference: existing! }];
      for (const id of cut) inverse.push({ op: 'set_shot', id, fields: { references: project.shots.find((s) => s.id === id)!.references } });
      return { project: { ...project, shots, references: project.references.filter((x) => x.id !== op.id) }, inverse, changed: cut };
    }
  }
}
