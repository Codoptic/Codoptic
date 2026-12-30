/**
 * The shape of a film, chosen by code: how long it is, what kind it is, how many shots, what each shot is for, its camera move
 * and whether it may carry a title. The model is then asked to fill each slot with words. Pure.
 */
import { LIMITS, MOVES, type Move } from '../types';

export const KINDS = ['advert', 'explainer', 'story', 'event', 'product', 'social'] as const;
export type Kind = (typeof KINDS)[number];
export type Role = 'hook' | 'problem' | 'product' | 'proof' | 'detail' | 'call';

const DEFAULT_SECONDS = 30;
const SHOT_EVERY = 5;
const MIN_SHOTS = 2;
const MAX_SHOTS = 12;

const ROLE_SEQUENCE: Record<Kind, Role[]> = {
  advert: ['hook', 'problem', 'product', 'proof', 'call'],
  explainer: ['hook', 'problem', 'product', 'detail', 'proof', 'call'],
  story: ['hook', 'detail', 'problem', 'detail', 'product', 'call'],
  event: ['hook', 'detail', 'detail', 'product', 'call'],
  product: ['hook', 'product', 'detail', 'proof', 'call'],
  social: ['hook', 'product', 'detail', 'call'],
};

/** What each part of the film is for, in plain words the model reads. */
export const ROLE_HELP: Record<Role, string> = {
  hook: 'Open with the thing that stops the viewer. One short line.',
  problem: 'Name the problem the viewer has, in the person\'s own words.',
  product: 'Show what the thing is or does.',
  proof: 'Show a fact, a figure or a quote the person gave. Never invent one.',
  detail: 'Show one concrete detail of the story or the place.',
  call: 'Tell the viewer what to do next, using only a contact, date or place the person gave.',
};

const MOVE_CYCLE: Move[] = ['push_in', 'pan_right', 'hold', 'pull_out', 'pan_left', 'tilt_up'];

const KIND_WORDS: Array<[Kind, RegExp]> = [
  ['event', /\b(event|festival|open day|workshop|concert|meetup|opening)\b/i],
  ['social', /\b(social|tiktok|reel|instagram|short video|post)\b/i],
  ['product', /\b(product|app|gadget|device|feature)s?\b/i],
  ['advert', /\b(advert|ad|ads|commercial|promo|promotion|sell|offer)\b/i],
  ['story', /\b(story|tale|journey|memoir|once upon)\b/i],
];

export function detectKind(request: string): Kind {
  for (const [kind, pattern] of KIND_WORDS) if (pattern.test(request)) return kind;
  return 'explainer';
}

/** The wanted length in seconds, read from the request. 30 when it does not say. */
const SPOKEN: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, sixty: 60, ninety: 90 };

export function lengthFrom(request: string): number {
  const spoken = request.replace(/\b(one|two|three|four|five|six|ten|fifteen|twenty|thirty|forty|sixty|ninety)\b/gi, (w) => String(SPOKEN[w.toLowerCase()]));
  const m = /(\d+(?:\.\d+)?)\s*(seconds?|secs?|s\b|minutes?|mins?|m\b)/i.exec(spoken);
  if (!m) return DEFAULT_SECONDS;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  const seconds = unit.startsWith('m') && !unit.startsWith('ms') ? n * 60 : n;
  return Math.min(LIMITS.filmSeconds, Math.max(5, Math.round(seconds)));
}

export interface ShotSlot {
  index: number;
  role: Role;
  seconds: number;
  move: Move;
  cut: 'cut' | 'crossfade';
  titleAllowed: boolean;
  help: string;
}

export interface Shape {
  kind: Kind;
  seconds: number;
  shots: ShotSlot[];
  /** Same as shots, one line per slot: what the model is asked to fill. */
  slots: Array<{ index: number; role: Role; seconds: number; help: string }>;
}

export function planShape(input: { request: string; kind?: Kind; seconds?: number }): Shape {
  const kind = input.kind && (KINDS as readonly string[]).includes(input.kind) ? input.kind : detectKind(input.request);
  const seconds = input.seconds ?? lengthFrom(input.request);
  const count = Math.min(MAX_SHOTS, Math.max(MIN_SHOTS, Math.round(seconds / SHOT_EVERY)));
  const base = ROLE_SEQUENCE[kind];
  let roles: Role[];
  if (count <= base.length) roles = [...base.slice(0, count - 1), 'call'];
  else roles = [...base.slice(0, -1), ...Array<Role>(count - base.length).fill('detail'), base[base.length - 1]!];
  const each = Math.min(LIMITS.shotSeconds.max, Math.max(LIMITS.shotSeconds.min, Math.round((seconds / count) * 2) / 2));
  const shots: ShotSlot[] = roles.map((role, i) => ({
    index: i + 1,
    role,
    seconds: each,
    move: role === 'call' ? 'hold' : MOVE_CYCLE[i % MOVE_CYCLE.length]!,
    cut: i === 0 ? 'cut' : role === 'call' ? 'crossfade' : 'cut',
    titleAllowed: role === 'hook' || role === 'call',
    help: ROLE_HELP[role],
  }));
  // A move never repeats straight after itself: the cycle has six moves and the call always holds.
  for (let i = 1; i < shots.length; i++) if (shots[i]!.move === shots[i - 1]!.move) shots[i]!.move = MOVES.find((m) => m !== shots[i - 1]!.move)!;
  return {
    kind,
    seconds,
    shots,
    slots: shots.map((s) => ({ index: s.index, role: s.role, seconds: s.seconds, help: s.help })),
  };
}
