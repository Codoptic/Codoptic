/**
 * The film's composed music bed: which mood fits the film, composing and keeping the bed as one of the film's files, and making it
 * again at the film's length when the film is rendered. An uploaded file is never touched: only a bed with `made` is composed.
 */
import { createHash, randomInt } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { changeProject, readProject, storeAsset, type ChangeOutcome } from './store';
import { composeScoreAsync, wavBytes } from './score';
import type { Music, MusicMood, Project } from './types';

/** Words that say the film is about grief or remembrance. Such a film is never bright or driving. */
const MEMORIAL = /\b(memorial|memoriam|tribute|in memory|remember(?:ing|ed)?|funeral|farewell|condolence\w*|passed away|passing of|grief|mourn\w*|legacy|eulogy|obituary|rest in peace|we lost|lost (?:our|my|a|an))\b/gi;
const WORDS: Record<MusicMood, RegExp> = {
  warm: /\b(home|family|community|people|kitchen|town|friends?|welcome|everyday|local)\b/gi,
  tender: /\b(love|wedding|baby|mother|father|grand\w*|heart\w*|care\w*|tender|intimate|childhood|memories|parents?)\b/gi,
  calm: /\b(calm\w*|relax\w*|meditat\w*|sleep\w*|nature|forest|ocean|sea|mountain\w*|quiet\w*|peace\w*|slow\w*|mindful\w*|wellness|yoga|spa|gentle\w*|soft\w*|rain|lake|water|slow)\b/gi,
  bright: /\b(product|launch\w*|new|fun|kids?|summer|bright\w*|happy|party|celebrat\w*|food|coffee|bakery|playful|colou?rful|fresh|joy\w*|festival|sale|bold|upbeat|cheerful)\b/gi,
  driving: /\b(race\w*|sport\w*|match|game|athlet\w*|fitness|workout|gym|run(?:ning)?|marathon|speed|fast\w*|cars?|drives?|driving|motor\w*|energy|energetic|action|adventure|extreme|challenge|competition)\b/gi,
};
/** The order of ties: warm first, so a film with no clear words is warm. */
const ORDER: MusicMood[] = ['warm', 'tender', 'calm', 'bright', 'driving'];
const NO_MUSIC = /\b(no music|without music|no background music|no soundtrack|no score|music off|silent|silence|no sound|mute)\b/i;

/** The words of a film that say what it feels like: the idea, purpose, audience, look and title. */
function wordsOf(project: Pick<Project, 'idea' | 'purpose' | 'audience' | 'look' | 'title'>): string {
  return [project.title, project.idea, project.purpose, project.audience, project.look].join(' \n ');
}

/** The mood that fits a film, from its words. A memorial or tribute is always tender. Plain and small on purpose. */
export function moodFor(project: Pick<Project, 'idea' | 'purpose' | 'audience' | 'look' | 'title'>): MusicMood {
  const text = wordsOf(project);
  if (new RegExp(MEMORIAL.source, 'i').test(text)) return 'tender';
  let best: MusicMood = 'warm';
  let bestCount = 0;
  for (const mood of ORDER) {
    const count = (text.match(WORDS[mood]) ?? []).length;
    if (count > bestCount) {
      best = mood;
      bestCount = count;
    }
  }
  return best;
}

/** True when the person's words say the film has no music, or is silent. Checked on the request, before a film is made. */
export function wantsNoMusic(text: string): boolean {
  return NO_MUSIC.test(text);
}

const LABEL: Record<MusicMood, string> = { warm: 'Warm', bright: 'Bright', calm: 'Calm', driving: 'Driving', tender: 'Tender' };
export const bedTitle = (mood: MusicMood): string => `${LABEL[mood]} bed`;

/** The film's length as the bed is first made: the shots' lengths, else the length asked for, else half a minute. */
export function filmSecondsOf(project: Pick<Project, 'shots' | 'targetSeconds'>): number {
  const total = project.shots.reduce((sum, s) => sum + s.seconds, 0);
  const asked = total > 0 ? total : project.targetSeconds ?? 30;
  return Math.min(MAX_STORED_SECONDS, Math.max(5, Math.round(asked * 10) / 10));
}

/**
 * The longest bed kept as one of the film's files. A stored sound is limited to 50 MB, which is about four and a half minutes of
 * 16-bit stereo at 48 kHz. A longer film is still given its bed at render time (bedFileFor), so nothing is cut short.
 */
export const MAX_STORED_SECONDS = 240;

/** Where each shot starts, for the bed's chord changes to meet. */
export function cutsOf(project: Pick<Project, 'shots'>): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const s of project.shots) {
    starts.push(at);
    at += s.seconds;
  }
  return starts;
}

const SAFE_SEED = 0x7fffffff;
/** A fresh seed for a new version of the bed. */
export const newSeed = (): number => randomInt(1, SAFE_SEED);

/** Composes the bed for one mood and seed at a length, as WAV bytes, yielding while it works. */
export async function composeBedBytes(input: { mood: MusicMood; seed: number; seconds: number; cuts: number[] }): Promise<Uint8Array> {
  return wavBytes(await composeScoreAsync({ mood: input.mood, seed: input.seed, seconds: input.seconds, cuts: input.cuts }));
}

export type BedChoice = { off: true } | { mood?: MusicMood; seed?: number };

/**
 * Changes the film's music: a composed bed in a mood (a new seed for another version), or no music. The bed is kept as one of the
 * film's files and the film's music is set to it. The level and the uploaded files are not touched by a composed bed.
 */
export async function setBed(id: string, choice: BedChoice, requestId?: string): Promise<ChangeOutcome> {
  const film = await readProject(id);
  if (!film) return { ok: false, why: 'gone', error: 'There is no such film.' };
  if ('off' in choice) {
    return changeProject(id, { rev: film.rev, requestId: requestId ?? `bed-off-${Date.now().toString(36)}-${randomInt(1e6)}`, by: 'person', ops: [{ op: 'set', fields: { music: { asset: null, title: '', made: null } } }] });
  }
  const mood = choice.mood ?? film.music.made?.mood ?? moodFor(film);
  const seed = choice.seed ?? newSeed();
  const seconds = filmSecondsOf(film);
  const bytes = await composeBedBytes({ mood, seed, seconds, cuts: cutsOf(film) });
  const saved = await storeAsset(id, 'sound', bytes);
  if (!saved.ok) return { ok: false, why: 'invalid', error: saved.reason };
  const music: Partial<Music> = { asset: saved.hash, title: bedTitle(mood), made: { mood, seed, seconds } };
  const now = (await readProject(id)) ?? film;
  return changeProject(id, { rev: now.rev, requestId: requestId ?? `bed-${seed}-${randomInt(1e6)}`, by: 'person', ops: [{ op: 'set', fields: { music } }] });
}

/** Whether a composed bed must be made again for a film of this length: it fits the film exactly, or it does not. */
export function needsRecompose(made: NonNullable<Music['made']>, total: number): boolean {
  return Math.abs(made.seconds - total) > 0.05;
}

/**
 * The music file the render mixes under the voice. An uploaded file, or a bed that already fits, is used as it is. A composed bed
 * that does not fit the film's length is made again at that length into the film's work folder, where it is kept for next time.
 */
export async function bedFileFor(
  project: Pick<Project, 'music' | 'shots'>,
  total: number,
  env: { workDir: string; assetPath: (hash: string) => string | null },
): Promise<string | null> {
  const { music } = project;
  if (!music.made) return music.asset ? env.assetPath(music.asset) : null;
  if (!needsRecompose(music.made, total)) {
    const stored = music.asset ? env.assetPath(music.asset) : null;
    if (stored) return stored;
  }
  const { mood, seed } = music.made;
  const seconds = Math.round(total * 1000) / 1000;
  const key = createHash('sha256').update(JSON.stringify(['bed-v1', mood, seed, seconds, cutsOf(project)])).digest('hex').slice(0, 32);
  const dir = path.join(env.workDir, 'music');
  const file = path.join(dir, `${key}.wav`);
  if (await fs.stat(file).then(() => true, () => false)) return file;
  await fs.mkdir(dir, { recursive: true });
  const bytes = await composeBedBytes({ mood, seed, seconds, cuts: cutsOf(project) });
  const part = `${file}.${randomInt(1e9)}.part`;
  await fs.writeFile(part, bytes, { mode: 0o600 });
  await fs.rename(part, file);
  return file;
}

/**
 * A new film's bed, unless the person's words say there is no music. Called when a film is started, with the words it was started
 * from. Nothing is changed when the words say no.
 */
export async function addDefaultBed(id: string, words: string): Promise<ChangeOutcome | null> {
  if (wantsNoMusic(words)) return null;
  return setBed(id, {});
}
