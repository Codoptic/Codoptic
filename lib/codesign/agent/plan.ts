/**
 * The plan a person's brief becomes before any board is drawn: the kind, a title, and for each board its name, its purpose and
 * its layout. Checked in code, so a bad layout id or a repeated slide comes back as one line that names the field to change.
 * Layouts left out are chosen by choose(), the same chooser the library uses, so the model is never asked to set the rhythm.
 */
import { layoutWithoutPicture, standInNote } from '../layouts/pictureless';
import { choose, findLayout, layoutsOf, sizeFromWords, themeById } from '../layouts';
import type { BriefFacts } from '../layouts';
import type { Family, Mood, SizeKey } from '../layouts';
import { nearestLayout, nearestTheme } from './nearest';
import { groupCampaigns } from './campaign';
import { figuresGiven, figuresNeeded, makesClaims, needsQuote, pageForFigures } from './figures';

export const PLAN_KINDS = ['deck', 'report', 'poster', 'social', 'phone', 'web', 'dashboard', 'price', 'certificate'] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];
export const PLAN_MOODS: Mood[] = ['serious', 'playful', 'calm', 'bold', 'technical'];
/** The most boards one plan may hold. A deck can run to twenty slides. */
export const MAX_PLAN_BOARDS = 20;

const FAMILY_OF: Record<PlanKind, Family> = {
  deck: 'slide', report: 'report', poster: 'poster', social: 'social', phone: 'phone', web: 'web', dashboard: 'dashboard', price: 'price', certificate: 'certificate',
};

export interface PlanBoard {
  name: string;
  purpose: string;
  layout: string;
  size: SizeKey;
  /** Boards that are sizes of one thing share a campaign id, and so one set of words. */
  campaign?: string;
}

/** The words every board of a campaign carries, the same on each board and cut to fit its slot. */
export interface SharedWords {
  headline?: string;
  body?: string;
  button?: string;
}

export interface DesignPlan {
  kind: PlanKind;
  title: string;
  audience?: string;
  mood?: Mood;
  theme: string;
  boards: PlanBoard[];
  /** The campaign's shared words, from the plan, so the sizes of one thing say the same thing. */
  words?: SharedWords;
}

/** The shared words the plan gave, trimmed; empty ones are left out. Undefined when none is given. */
export function sharedWordsOf(raw: unknown): SharedWords | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: SharedWords = {};
  for (const key of ['headline', 'body', 'button'] as const) {
    const v = text(r[key]);
    if (v) out[key] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export type PlanCheck = { ok: true; plan: DesignPlan; notes: string[] } | { ok: false; errors: string[] };

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

const stem = (word: string) => word.toLowerCase().replace(/(?:ies|es|s)$/, '');
const topicWords = (words: string) => (words.match(/[\p{L}\p{N}]{3,}/gu) ?? []).map(stem).filter((w) => !['the', 'our', 'your', 'and', 'for', 'with'].includes(w));

/**
 * The topics the model says the person listed that no board is about. Only a topic the brief really holds, word for word, counts,
 * so a topic the model adds of its own never costs a board. A five-slide deck lost its team page to a cover this way (31 Dec 2026).
 */
export function topicsWithoutBoard(raw: unknown, boards: Array<Record<string, unknown>>, given: string | undefined): string[] {
  if (!Array.isArray(raw) || !given) return [];
  const brief = given.toLowerCase();
  const seen = new Set<string>();
  const topics = raw.map(text).filter((topic) => {
    const key = topicWords(topic).join(' ');
    if (!key || seen.has(key) || !brief.includes(topic.toLowerCase())) return false;
    seen.add(key);
    return true;
  });
  const about = (b: Record<string, unknown>, words: string[], where: string) => { const said = topicWords(where); return words.some((w) => said.includes(w)) && b; };
  const unnamed = topics.filter((topic) => !boards.some((b) => about(b, topicWords(topic), text(b.name))));
  // With a board to spare for each, one that is named for another topic, or is the cover, does not stand for this one as well:
  // "the ask" said to "ask investors to back the team" let the team page go.
  const free = boards.length < topics.length ? boards : boards.filter((b) => !COVER.test(text(b.name)) && !topics.some((topic) => about(b, topicWords(topic), text(b.name))));
  return unnamed.filter((topic) => !free.some((b) => about(b, topicWords(topic), text(b.purpose))));
}

const COVER = /^(cover|title)\b/i;
const LIST = /\b(?:cover(?:ing|s)?|includ(?:e|es|ing)|(?:slides|pages|sections|boards) (?:on|about))\s*:?\s+([^.!?;\n]+)/iu;

/**
 * The topics a brief lists itself: "Cover the team, the problem, traction and the ask." The model often leaves one out of its own
 * list. Only a plain list of three or more short names counts, so a sentence that is not a list never asks for anything.
 */
export function listedTopics(given: string | undefined): string[] {
  const list = given ? LIST.exec(given)?.[1] : undefined;
  if (!list || /^(?:with|page|photo|picture|image|art|letter)\b/iu.test(list)) return [];
  const items = list.split(/\s*,\s*(?:and\s+)?|\s+and\s+/iu).map((item) => item.trim()).filter(Boolean);
  return items.length >= 3 && items.every((item) => item.split(/\s+/u).length <= 4 && topicWords(item).length > 0 && !/\d/u.test(item)) ? items : [];
}

/** Checks a plan from the model. Errors are returned all together, each naming the board and the field. */
export function checkPlan(input: Record<string, unknown>, opts: { hasPicture?: boolean; given?: string } = {}): PlanCheck {
  const errors: string[] = [];
  const notes: string[] = [];
  const kind = text(input.kind) as PlanKind;
  if (!PLAN_KINDS.includes(kind)) errors.push(`The kind "${text(input.kind)}" is not one of ${PLAN_KINDS.join(', ')}. Change kind.`);
  const title = text(input.title);
  if (!title) errors.push('The title is missing. Give the design a short title in the words of the brief.');
  if (title.length > 120) errors.push(`The title is ${title.length} characters. Cut it to 120 or fewer.`);

  const mood = text(input.mood) as Mood;
  if (mood && !PLAN_MOODS.includes(mood)) errors.push(`The mood "${mood}" is not one of ${PLAN_MOODS.join(', ')}. Change mood, or leave it out.`);

  const rawBoards = Array.isArray(input.boards) ? (input.boards as Array<Record<string, unknown>>) : undefined;
  if (!rawBoards || rawBoards.length === 0) errors.push('The plan needs at least one board in boards.');
  if (rawBoards && rawBoards.length > MAX_PLAN_BOARDS) errors.push(`A plan holds at most ${MAX_PLAN_BOARDS} boards; this one has ${rawBoards.length}. Merge boards or split the design.`);
  if (errors.length > 0 || !rawBoards || !PLAN_KINDS.includes(kind)) return { ok: false, errors };

  const listed = listedTopics(opts.given);
  const asked = [...(rawBoards.length >= listed.length ? listed : []), ...(Array.isArray(input.topics) ? input.topics : [])];
  const skipped = topicsWithoutBoard(asked, rawBoards, opts.given);
  if (skipped.length > 0) {
    const cover = rawBoards.find((b) => COVER.test(text(b.name)));
    return { ok: false, errors: [`The person asked for ${skipped.map((t) => `"${t}"`).join(' and ')}, and no board is about ${skipped.length === 1 ? 'it' : 'them'}. Give each its own board${cover ? `, and when the number of boards is fixed, leave out "${text(cover.name)}"` : ''}.`] };
  }

  const count = rawBoards.length;
  const facts: BriefFacts = { kind, slides: count, title, mood: mood || undefined };
  const suggested = choose(facts);
  const family = FAMILY_OF[kind];

  // A theme the library does not hold is replaced by the nearest one, or the chooser's, and noted. Never refused.
  let theme = text(input.theme);
  if (theme && !themeById(theme)) {
    const near = nearestTheme(theme) ?? suggested.theme;
    notes.push(`There is no theme "${theme}", so ${near} is used.`);
    theme = near;
  } else if (!theme) {
    theme = suggested.theme;
  }

  // With the brief at hand, a layout that must show more figures than the brief gives is not used: its writer would make them up.
  // The same goes for a layout that is a quotation, when the brief quotes nobody.
  const given = makesClaims(kind) ? opts.given : undefined;
  const tooMany = given === undefined ? [] : layoutsOf(family).filter((l) => figuresNeeded(l) > figuresGiven(given) || needsQuote(l, given)).map((l) => l.id);

  const boards: PlanBoard[] = [];
  rawBoards.forEach((raw, i) => {
    const n = i + 1;
    const name = text(raw.name);
    const purpose = text(raw.purpose);
    if (!name) errors.push(`Board ${n} needs a name. Give it a short name in the words of the brief.`);
    if (!purpose) errors.push(`Board ${n} needs a purpose: one line on the one thing it says.`);

    const named = sizeFromWords(`${name} ${purpose}`);
    const hint = (kind === 'deck' ? suggested.steps[i] : suggested.steps[0])?.layout;
    const prev = boards[boards.length - 1]?.layout;
    let layoutId = text(raw.layout);
    if (!layoutId) {
      layoutId = hint ?? '';
      notes.push(`Board ${n} has no layout, so the library chose ${layoutId}.`);
    }
    // With no picture in the design and none that can be made, a picture layout is replaced by one that needs no picture.
    const stood = layoutWithoutPicture(layoutId, opts.hasPicture !== false);
    if (stood.from) {
      notes.push(`Board ${n}: ${standInNote(stood)}`);
      layoutId = stood.id;
    }
    const summary = given === undefined ? undefined : pageForFigures(layoutId, kind, rawBoards.length, given);
    if (summary) {
      notes.push(`Board ${n}: the brief is a few key figures, so ${summary} sets them large in place of ${layoutId}.`);
      layoutId = summary;
    }
    // A layout that is unknown, or from another family, is replaced by the nearest one of the family for this board. Never refused.
    let layout = findLayout(layoutId);
    let substituted = false;
    const avoid = [...(kind === 'deck' && prev ? [prev] : []), ...tooMany];
    if (!layout || layout.family !== family) {
      const why = !layout ? `${layoutId} is not in the library` : `${layout.id} is a ${layout.family} layout, and a ${kind} board needs a ${family} layout`;
      layout = nearestLayout({ family, purpose: `${name} ${purpose}`, avoid, suggested: hint, size: named }) as typeof layout;
      notes.push(`Board ${n}: ${why}, so ${layout?.id} is used.`);
      substituted = true;
    } else if (tooMany.includes(layout.id)) {
      const plain = nearestLayout({ family, purpose: `${name} ${purpose}`, avoid, suggested: hint, size: named }) as typeof layout;
      notes.push(`Board ${n}: ${layout.id} needs figures or a quotation the brief does not give, so ${plain?.id} is used.`);
      layout = plain;
      substituted = true;
    } else if (avoid.includes(layout.id)) {
      // A deck never repeats a layout back to back: another of the family is chosen in code.
      const other = nearestLayout({ family, purpose: `${name} ${purpose}`, avoid, suggested: hint, size: named }) as typeof layout;
      notes.push(`Board ${n} uses ${layout.id}, the same layout as board ${i}, so ${other?.id} is used.`);
      layout = other;
      substituted = true;
    }
    if (!layout) {
      errors.push(`Board ${n} has no layout in the family ${family}. Change kind.`);
      return;
    }
    // A size the words name ("LinkedIn banner") decides the board's size when the layout comes in it. Otherwise the explicit size, then the default.
    const requested = (text(raw.size) || layout.defaultSize) as SizeKey;
    const explicit = substituted && !layout.sizes.includes(requested) ? layout.defaultSize : requested;
    const size = named && layout.sizes.includes(named) && layout.sizes.includes(explicit) ? named : explicit;
    if (!layout.sizes.includes(size)) {
      errors.push(`Board ${n}: ${layout.id} comes in ${layout.sizes.join(', ')}, not "${size}". Change size.`);
      return;
    }
    const campaign = text(raw.campaign);
    boards.push({ name: name || `Board ${n}`, purpose, layout: layout.id, size, ...(campaign ? { campaign } : {}) });
  });

  if (errors.length > 0) return { ok: false, errors };
  // Sizes of one thing in a social plan share a campaign, even when the model names none.
  const grouped = groupCampaigns(boards, kind);
  return {
    ok: true,
    notes,
    plan: { kind, title, audience: text(input.audience) || undefined, mood: mood || undefined, theme, boards: grouped, ...(sharedWordsOf(input.words) ? { words: sharedWordsOf(input.words) } : {}) },
  };
}
