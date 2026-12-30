/**
 * The calls the Costudio screens make. Until the project store, agent and routes exist, every call is answered by the
 * in-memory fake in ./fake/fakeStore.ts, which runs the same rules (ops, revisions, undo) as the server will. Replace the
 * bodies with fetch calls to /api/costudio; the names and shapes here are the contract.
 */
import type { Format, Job, Op, Project } from '@/lib/costudio/types';
import * as fake from './fake/fakeStore';

export interface FilmSummary { id: string; title: string; idea: string; rev: number; updatedAt: number; seconds: number; shots: number; poster: string | null; formats: Format[] }

export type ChangeResult =
  | { ok: true; rev: number; project: Project }
  | { ok: false; why: 'stale' | 'invalid' | 'missing' | 'offline'; detail: string; project?: Project };

export interface ChangeRequest { rev: number; requestId: string; ops: Op[]; label?: string }

export type FilmEvent =
  | { type: 'change'; rev: number; requestId: string }
  | { type: 'job'; job: Job };

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; summary: string; ok: boolean }
  | { type: 'done'; reason: 'done' | 'stopped' }
  | { type: 'error'; message: string };

/** Films that are not in the trash, newest first. */
export const listFilms = (): Promise<{ films: FilmSummary[] }> => fake.listFilms(false);
export const listTrash = (): Promise<{ films: FilmSummary[] }> => fake.listFilms(true);
/** Makes a film from one sentence. Planning starts with plan(). */
export const createFilm = (input: { idea: string; seconds: number; formats: Format[] }): Promise<{ id: string }> => fake.createFilm(input);
export const trashFilm = (id: string): Promise<{ ok: boolean }> => fake.trashFilm(id);
export const restoreFilm = (id: string): Promise<{ ok: boolean }> => fake.restoreFilm(id);
/** The film, its jobs, and whether it exists. */
export const readFilm = (id: string): Promise<{ project: Project; jobs: Job[] } | { missing: true }> => fake.readFilm(id);
/** One change. The rev is the one the screen last saw; a change on an older rev is refused with the present film. */
export const change = (id: string, request: ChangeRequest): Promise<ChangeResult> => fake.change(id, request);
export const undo = (id: string, requestId: string): Promise<ChangeResult> => fake.step(id, 'undo', requestId);
export const redo = (id: string, requestId: string): Promise<ChangeResult> => fake.step(id, 'redo', requestId);
export const history = (id: string): Promise<{ canUndo: boolean; canRedo: boolean }> => fake.history(id);
/** Plans the shots from the sentence. The shots arrive as change events, one by one. */
export const plan = (id: string, requestId: string): Promise<{ ok: boolean; detail?: string }> => fake.plan(id, requestId);
/** Makes a new picture for a shot: a new take, which is chosen and never replaces an older one. */
export const makePicture = (id: string, shot: string, requestId: string): Promise<{ ok: boolean; detail?: string }> => fake.makePicture(id, shot, requestId);
/** Keeps a file the person gave (a picture or sound) and returns its asset name. */
export const uploadAsset = (id: string, file: File): Promise<{ asset: string }> => fake.uploadAsset(id, file);
/** Exports the chosen formats, as a draft (half size) or the full film. One job per format. */
export const exportFilm = (id: string, input: { formats: Format[]; draft: boolean; requestId: string }): Promise<{ jobs: Job[] }> => fake.exportFilm(id, input);
/** What this Mac can do. ffmpeg missing means export cannot run and says the one command to run. */
export const environment = (): Promise<{ ffmpeg: boolean; finder: boolean; ffmpegCommand: string }> => fake.environment();
/** Asks the agent. Its words and changes arrive as events; a change it makes comes as a change event with its own request id. */
export const agent = (id: string, message: string, requestId: string, onEvent: (e: AgentEvent) => void, signal?: AbortSignal): Promise<void> => fake.agent(id, message, requestId, onEvent, signal);
/** Says a line in the chosen voice, on this Mac. Returns false when speech is not there. */
export const listenVoice = (text: string): Promise<{ ok: boolean; detail?: string }> => fake.listenVoice(text);
/** Changes and jobs of one film from any window. Returns the function that stops listening. */
export const subscribe = (id: string, onEvent: (e: FilmEvent) => void): (() => void) => fake.subscribe(id, onEvent);
/** Where an asset can be shown from. */
export const assetUrl = (asset: string): string => fake.assetUrl(asset);
