/**
 * Costudio makes a film from a sentence: a script, a storyboard of stills the person can change, then a finished film with camera
 * moves, a voice, captions and music. Everything up to the finished film is free on this Mac. A generated video clip can replace a
 * still, shot by shot, and a paid one only ever starts after the person has seen its cost and said yes.
 *
 * This file is the contract between the project (store.ts, ops.ts), the planner and tools (agent/), the renderer (render/), the
 * routes (app/api/costudio) and the screens (components/costudio). Times are in seconds, money in US cents.
 */

export const FORMATS = ['16:9', '9:16', '1:1', '4:5'] as const;
export type Format = (typeof FORMATS)[number];
/** The size each format is delivered at. A draft is drawn at half. */
export const FORMAT_SIZE: Record<Format, { width: number; height: number }> = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
};
export const FPS = 30;

/** How the camera moves over a still. A generated clip has its own movement, so this is not used once one is chosen. */
export const MOVES = ['hold', 'push_in', 'pull_out', 'pan_left', 'pan_right', 'tilt_up', 'tilt_down'] as const;
export type Move = (typeof MOVES)[number];
/** How a shot begins. */
export const CUTS = ['cut', 'crossfade', 'fade_black'] as const;
export type Cut = (typeof CUTS)[number];

export const TITLE_PLACES = ['centre', 'lower', 'upper'] as const;
export interface ShotTitle { text: string; place: (typeof TITLE_PLACES)[number] }

/** One version of a shot's picture or clip. Takes are kept, so the person can go back to any of them. */
export interface Take {
  id: string;
  kind: 'still' | 'clip';
  /** A file in the project's assets, named by its own hash. */
  asset: string;
  mime: string;
  width: number;
  height: number;
  /** A clip's own length. */
  seconds?: number;
  /** Where this clip starts playing, in seconds inside the clip. Set by a trim or a split; absent: 0. Belongs to the clip, so a later clip starts at 0. */
  trimFrom?: number;
  /** What made it: a model's name, or 'upload'. */
  by: string;
  /** The words it was made from, so a later change of the shot shows that this take is older than its words. */
  prompt: string;
  /** A clip made with a steady camera in its words: the film adds the shot's chosen move. Absent on older clips, whose words hold the move. */
  camera?: 'steady';
  costCents: number;
  at: number;
}

export interface Shot {
  id: string;
  /** A short name for the card, such as "Rain on the window". */
  name: string;
  /** The place or part of the story, so shots of one scene keep one look. */
  scene: string;
  /** What the picture shows: subject, place, light, framing. Never words to be drawn in the picture. */
  picture: string;
  /** What happens in the shot, for a generated clip. */
  action: string;
  /** People, products or places from the project's references that appear here. */
  references: string[];
  /** The narrator's words over this shot, or empty. */
  line: string;
  title: ShotTitle | null;
  /** The length asked for. A longer spoken line makes the shot longer: see timeline.ts. */
  seconds: number;
  move: Move;
  cut: Cut;
  takes: Take[];
  /** The take the film uses. A clip wins over a still. */
  still: string | null;
  clip: string | null;
  /** The voice that speaks this shot's line, from the system list. Absent or null: the film's voice. */
  voice?: string | null;
  /** On the first half of a split: the id of its second half. Its line may run on past its end into that half only. Cleared when the line changes. */
  carry?: string;
  /** Where this piece sits in its shot's camera move: it starts `offset` seconds into a shot `of` seconds long. Absent: the whole shot. */
  part?: { offset: number; of: number };
}

/** Someone or something that must look the same in every shot. */
export interface Reference {
  id: string;
  name: string;
  kind: 'person' | 'product' | 'place' | 'style';
  /** The words that go into every picture it appears in. */
  look: string;
  /** A picture the person gave, or a take they chose to keep as the reference. */
  asset: string | null;
}

export interface Voice {
  on: boolean;
  /** 'mac' is the Mac's own speech, free and on this Mac. Others are added in voice.ts. */
  engine: 'mac' | 'kokoro';
  name: string;
  /** Words a minute, 120 to 220. */
  rate: number;
  /** The voice's level: 1 is the level the voice was made at. 0 to 2. Absent: 1. */
  level?: number;
}
/** The soft beds the code can compose (score.ts). */
export const MUSIC_MOODS = ['warm', 'bright', 'calm', 'driving', 'tender'] as const;
export type MusicMood = (typeof MUSIC_MOODS)[number];

export interface Music {
  /** A sound file in the project's assets, given by the person or composed on this Mac. */
  asset: string | null;
  title: string;
  /** 0 to 1, before it is lowered under the voice. */
  level: number;
  /** Set when the bed was composed by code: it is made again at the film's length when the film changes length. Null or absent for an uploaded file. */
  made?: { mood: MusicMood; seed: number; seconds: number } | null;
  /** How far the music goes down under the voice: 1 is the level the film has always used. 0 to 2. Absent: 1. */
  under?: number;
}
export interface Captions { on: boolean; style: 'plain' | 'bold' | 'karaoke' }

export interface Project {
  id: string;
  title: string;
  /** The start picture: a shot's picture or a frame of its clip at `at` seconds. Null or absent: the first shot with a picture. */
  poster?: { shot: string; at: number } | null;
  /** The person's own words. Facts in the film come only from here and from what they add later. */
  idea: string;
  /** What the film is for and who watches, in one line each. */
  purpose: string;
  audience: string;
  formats: Format[];
  /** The length the person asked for on the start page, in seconds. Optional: films made before it have none. */
  targetSeconds?: number;
  /** The style every picture shares: medium, light, colour, lens. */
  look: string;
  /** Colours and font for titles and captions. */
  brand: { ink: string; paper: string; accent: string; font: 'Inter' | 'Source Serif 4' | 'JetBrains Mono' };
  references: Reference[];
  shots: Shot[];
  voice: Voice;
  music: Music;
  captions: Captions;
  /** The most that may be spent on this film. 0: nothing paid, ever. The person sets it; no tool can. */
  budgetCents: number;
  /** Every change raises it. A change sent with an older one is refused, so two editors never overwrite each other. */
  rev: number;
  createdAt: number;
  updatedAt: number;
}

export type ShotFields = Partial<Pick<Shot, 'name' | 'scene' | 'picture' | 'action' | 'references' | 'line' | 'title' | 'seconds' | 'move' | 'cut' | 'voice'>>;
/** A change to the film's settings. Voice, music and brand merge: a field that is not given keeps its value. */
export type ProjectFields = Partial<Omit<Pick<Project, 'title' | 'purpose' | 'audience' | 'formats' | 'look' | 'brand' | 'voice' | 'music' | 'captions'>, 'brand' | 'voice' | 'music'>> & {
  brand?: Partial<Project['brand']>;
  voice?: Partial<Voice>;
  music?: Partial<Music>;
};

/** Every change, by the person or an agent, is a list of these. Each list is one undo step (store.ts keeps the history). */
export type Op =
  /** `exact` is set only by undo: it puts the fields back as they were, without merging objects. */
  | { op: 'set'; fields: ProjectFields; exact?: boolean }
  | { op: 'add_shot'; shot: ShotFields & { id?: string }; at?: number }
  | { op: 'set_shot'; id: string; fields: ShotFields }
  | { op: 'move_shot'; id: string; to: number }
  | { op: 'remove_shot'; id: string }
  | { op: 'duplicate_shot'; id: string; into?: string }
  | { op: 'add_take'; shot: string; take: Take; use?: boolean }
  | { op: 'use_take'; shot: string; take: string | null; kind: 'still' | 'clip' }
  /** Undo of add_take only. Not a name the model can send: parseOps accepts it when the store asks for an internal parse. */
  | { op: 'remove_take'; shot: string; take: string }
  | { op: 'set_reference'; reference: Reference }
  | { op: 'remove_reference'; id: string }
  /** Cuts a shot in two at `at` seconds into it. The first half keeps the id, its line and its title; the second half is new and silent. */
  | { op: 'split_shot'; id: string; at: number; into?: string }
  /** Sets the shot's length: `from` to `to` seconds inside its clip (for a still, `from` is 0 and `to` is its time on screen). */
  | { op: 'trim_shot'; id: string; from: number; to: number }
  /** Sets the start picture. A null shot clears it. `at` is seconds into that shot. */
  | { op: 'set_poster'; shot: string | null; at: number }
  /** Undo of split_shot and trim_shot only: puts a shot back exactly as it was. Accepted only when the store asks for an internal parse. */
  | { op: 'put_shot'; shot: Shot; at?: number }
  /** Undo of set_poster only: puts the start picture back, or removes it when it was absent. */
  | { op: 'put_poster'; poster?: { shot: string; at: number } | null };

/** Money spent or allowed. Lines are only ever added (ledger.ts). */
export type LedgerLine =
  | { at: number; kind: 'budget'; cents: number }
  | { at: number; kind: 'approved'; quote: string; cents: number; shots: string[] }
  | { at: number; kind: 'spent'; quote: string; shot: string; cents: number; provider: string; jobId: string }
  | { at: number; kind: 'released'; quote: string; cents: number; why: string };

/** One thing to be made: a picture, a clip, or the film. It outlives the page and a restart (jobs.ts). */
export interface Job {
  id: string;
  project: string;
  kind: 'still' | 'clip' | 'film';
  shot?: string;
  format?: Format;
  draft?: boolean;
  /** A clip of a shot longer than one clip: how many clips the shot is made from. Absent or 1 for one clip. */
  parts?: number;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'stopped';
  /** 0 to 1 when it is known. */
  progress: number | null;
  /** One plain line for the person: what it is doing, or why it failed and what to do. */
  says: string;
  /** The film's file, once made. */
  result?: { asset: string; seconds: number; bytes: number };
  at: number;
  endedAt?: number;
  /** A finished clip job: the seconds one clip took to make, without the time it waited its turn. Absent when this run made none. */
  clipSeconds?: number;
}

/** A shot's place in the finished film, worked out by timeline.ts and used by both the renderer and the screen. */
export interface Placed {
  shot: string;
  start: number;
  /** The real length: the length asked for, or the spoken line plus a breath, whichever is longer. */
  seconds: number;
  /** The overlap with the shot before, for a crossfade. */
  overlap: number;
  words: { text: string; start: number; end: number }[];
  /** When this shot's spoken line starts on the film's clock. Absent when the shot has no line. Usually the shot's start; later when the line before it runs on. */
  speech?: number;
  /** True when the film was made longer so that this shot's line is not cut at the end. The editor says so. */
  grown?: boolean;
}

export const LIMITS = { shots: 60, shotSeconds: { min: 1, max: 20 }, level: { min: 0, max: 2 }, filmSeconds: 600, words: { picture: 1200, line: 600, title: 90, name: 60 }, takes: 30, references: 12 } as const;
