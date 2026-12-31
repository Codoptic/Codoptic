/**
 * The shape of a film, chosen by code: how long it is, what kind it is, how many shots, what each shot is for, how long it
 * runs, its camera move and whether it may carry a title. The model is then asked to fill each slot with words. Pure.
 */
import { LIMITS, MOVES, type Move } from '../types';

export const KINDS = ['advert', 'explainer', 'story', 'event', 'product', 'social', 'tribute', 'trailer'] as const;
export type Kind = (typeof KINDS)[number];
export type Role =
  | 'hook'
  | 'problem'
  | 'product'
  | 'proof'
  | 'detail'
  | 'call'
  | 'opening'
  | 'want'
  | 'trouble'
  | 'try'
  | 'turn'
  | 'ending'
  | 'step'
  | 'memory'
  | 'tease';

const DEFAULT_SECONDS = 30;
const SHOT_EVERY = 5;
const MIN_SHOTS = 2;
const MAX_SHOTS = LIMITS.shots;

interface KindPlan {
  /** The roles of a film of the fewest shots, in order. The first and the last are never dropped. */
  full: Role[];
  /** A longer film repeats this role. */
  grow: Role;
  /** Repeated roles go before this one. */
  growBefore: Role;
  /** When the film is shorter than `full`, these roles go first, in this order. */
  drop: Role[];
}

const PLAN: Record<Kind, KindPlan> = {
  advert: { full: ['hook', 'problem', 'product', 'proof', 'call'], grow: 'detail', growBefore: 'call', drop: ['detail', 'proof', 'problem', 'product'] },
  explainer: { full: ['hook', 'step', 'ending'], grow: 'step', growBefore: 'ending', drop: ['step'] },
  story: { full: ['opening', 'want', 'trouble', 'try', 'turn', 'ending'], grow: 'try', growBefore: 'turn', drop: ['want', 'trouble', 'try', 'turn'] },
  event: { full: ['hook', 'detail', 'product', 'call'], grow: 'detail', growBefore: 'product', drop: ['detail', 'product'] },
  product: { full: ['hook', 'product', 'detail', 'proof', 'call'], grow: 'detail', growBefore: 'proof', drop: ['detail', 'proof', 'product'] },
  social: { full: ['hook', 'product', 'detail', 'call'], grow: 'detail', growBefore: 'call', drop: ['detail', 'product'] },
  tribute: { full: ['opening', 'memory', 'ending'], grow: 'memory', growBefore: 'ending', drop: ['memory'] },
  trailer: { full: ['hook', 'tease', 'turn', 'call'], grow: 'tease', growBefore: 'turn', drop: ['tease', 'turn'] },
};

/** What each part of the film is for, in plain words the model reads. One or two sentences each. */
export const ROLE_HELP: Record<Role, string> = {
  hook: 'Open with the thing that stops the viewer. One short line.',
  problem: 'Name the problem the viewer has, in the person\'s own words.',
  product: 'Show what the thing is or does.',
  proof: 'Show a fact, a figure or a quote the person gave. Never invent one.',
  detail: 'Show one concrete detail of the story or the place.',
  call: 'Tell the viewer what to do next, using only a contact, date or place the person gave.',
  opening: 'Set the scene: who, where and when, in one short line.',
  want: 'Show what the main person wants.',
  trouble: 'Show what gets in the way. Make it a real problem.',
  try: 'Show one thing they try. Each try is harder than the last.',
  turn: 'Show the moment things change.',
  ending: 'Show how it ends, and let the picture rest.',
  step: 'Show one step, in the order it happens. Say what to do.',
  memory: 'Show one moment or detail the person gave. Keep it warm and simple.',
  tease: 'Show one thing that makes the viewer want more. Give nothing away.',
};

/** How long a role runs, against the others. A short opening, a longer turn, quick details, a held ending. */
const WEIGHT: Record<Role, number> = {
  hook: 0.8,
  opening: 0.8,
  problem: 1,
  want: 1,
  trouble: 1.2,
  try: 1,
  turn: 1.4,
  product: 1.2,
  proof: 1,
  detail: 0.7,
  step: 1,
  memory: 1,
  tease: 0.7,
  call: 1.4,
  ending: 1.6,
};

/** The camera moves a role may use, best first. Push in for feeling, pan for places and things, hold only for the end. */
const MOVE_FOR: Record<Role, Move[]> = {
  hook: ['push_in', 'pan_right'],
  opening: ['pan_right', 'push_in'],
  problem: ['pull_out', 'tilt_down'],
  want: ['push_in', 'tilt_up'],
  trouble: ['pull_out', 'tilt_down'],
  try: ['push_in', 'pan_left'],
  turn: ['tilt_up', 'push_in'],
  product: ['pan_left', 'pan_right'],
  proof: ['tilt_up', 'pan_left'],
  detail: ['pan_right', 'pan_left', 'tilt_down'],
  step: ['pan_right', 'pan_left'],
  memory: ['push_in', 'pan_right'],
  tease: ['pan_left', 'tilt_up'],
  call: ['hold'],
  ending: ['hold'],
};

const TITLE_ROLES: ReadonlySet<Role> = new Set<Role>(['hook', 'call', 'opening', 'ending']);

/** The first kind word that appears in the request wins, so "an ad that tells a story" is an advert and "explain the offer" is an explainer. */
const KIND_WORDS: Array<[Kind, RegExp]> = [
  ['explainer', /\b(explain\w*|explainer|tutorial|how-?to|walk-?through|guide|steps?|how\b[^.]*?\bworks?)\b/i],
  ['trailer', /\b(trailer|teaser|coming soon)\b/i],
  ['tribute', /\b(tribute|memorial|memor(y|ies)|remember\w*|farewell|in review|in memory of|celebrat\w* (the )?(life|years?)|life of|birthday(?! part)|anniversary|retire(s|ment|d)?|wedding(?! invit)|(for|about) (my|our) (dad|mum|mom|father|mother|parents?|wife|husband|partner|nan|nanna|pop|grand(ma|pa|mother|father|parents?)|brother|sister|friend|teacher|boss|colleague))\b/i],
  ['event', /\b(event|festival|open day|open house|workshop|concert|meetup|opening|party|f[eê]te|fair|market day|invit\w*)\b/i],
  ['social', /\b(social|tiktok|reel|instagram|short video|post)\b/i],
  ['advert', /\b(advert|ads?|commercial|promo|promote|promotion|promotional|sell|offer)\b/i],
  ['product', /\b(product|app|gadget|device|feature)s?\b/i],
  ['story', /\b(story|stories|storyteller|storytellers|storytelling|tales?|fables?|bedtime|once upon|journey|memoir|told by an? (?:old |kind |gentle )?(?:storyteller|character|animal|child))\b|\babout an? [\w'’ -]{2,60}?\s+who\b/i],
];

export function detectKind(request: string): Kind {
  let best: { kind: Kind; at: number } | null = null;
  for (const [kind, pattern] of KIND_WORDS) {
    const m = pattern.exec(request);
    if (m && (best === null || m.index < best.at)) best = { kind, at: m.index };
  }
  return best?.kind ?? 'explainer';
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

/** The roles of a film of this many shots: the kind's beats, with its repeated role added or taken away. */
export function rolesFor(kind: Kind, count: number): Role[] {
  const plan = PLAN[kind];
  const roles = [...plan.full];
  if (count > roles.length) {
    const at = Math.max(1, roles.indexOf(plan.growBefore));
    roles.splice(at, 0, ...Array<Role>(count - roles.length).fill(plan.grow));
    return roles;
  }
  for (const d of plan.drop) {
    while (roles.length > count) {
      const i = roles.findIndex((r, idx) => idx > 0 && idx < roles.length - 1 && r === d);
      if (i < 0) break;
      roles.splice(i, 1);
    }
  }
  if (roles.length > count) return [roles[0]!, ...roles.slice(1, -1).slice(0, count - 2), roles.at(-1)!];
  return roles;
}

/** Whole seconds for each shot, weighted by role, that add up to the total exactly. */
export function secondsFor(roles: Role[], total: number): number[] {
  const weights = roles.map((r) => WEIGHT[r]);
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map((x) => Math.max(1, Math.floor(x)));
  let left = total - out.reduce((a, b) => a + b, 0);
  const byFraction = raw.map((x, i) => ({ i, f: x - Math.floor(x) })).sort((a, b) => b.f - a.f || b.i - a.i);
  let k = 0;
  while (left > 0) {
    out[byFraction[k % byFraction.length]!.i]! += 1;
    left -= 1;
    k += 1;
  }
  while (left < 0) {
    const biggest = out.indexOf(Math.max(...out));
    if (out[biggest]! <= 1) break;
    out[biggest]! -= 1;
    left += 1;
  }
  return out;
}

/** A move for each shot: the first its role allows that is not the move before. Never the same twice running. */
function movesFor(roles: Role[]): Move[] {
  const moves: Move[] = [];
  for (const role of roles) {
    const prev = moves.at(-1);
    const pick = MOVE_FOR[role].find((m) => m !== prev) ?? MOVES.find((m) => m !== prev && m !== 'hold') ?? 'push_in';
    moves.push(pick);
  }
  return moves;
}

export function planShape(input: { request: string; kind?: Kind; seconds?: number }): Shape {
  const kind = input.kind && (KINDS as readonly string[]).includes(input.kind) ? input.kind : detectKind(input.request);
  const seconds = input.seconds ?? lengthFrom(input.request);
  const count = Math.min(MAX_SHOTS, Math.max(MIN_SHOTS, Math.round(seconds / SHOT_EVERY)));
  const roles = rolesFor(kind, count);
  const lengths = secondsFor(roles, seconds);
  const moves = movesFor(roles);
  const shots: ShotSlot[] = roles.map((role, i) => ({
    index: i + 1,
    role,
    seconds: lengths[i]!,
    move: moves[i]!,
    cut: i === 0 ? 'cut' : role === 'call' || role === 'ending' ? 'crossfade' : 'cut',
    titleAllowed: TITLE_ROLES.has(role),
    help: ROLE_HELP[role],
  }));
  return {
    kind,
    seconds,
    shots,
    slots: shots.map((s) => ({ index: s.index, role: s.role, seconds: s.seconds, help: s.help })),
  };
}
