/**
 * The calls the Costudio screens make to the Costudio routes (app/api/costudio). A network failure comes back as an `offline`
 * result rather than a throw; a refusal comes back with the reason the server gave. The names and result shapes are the ones the
 * screens use.
 */
import type { Format, Job, MusicMood, Op, Project } from '@/lib/costudio/types';
import { chosenModel } from '@/components/shared/chosenModel';
import { markServerWork } from './client/ownRequests';
import type { ClipSetupView } from '@/lib/costudio/clips/view';

export interface FilmSummary { id: string; title: string; idea: string; rev: number; updatedAt: number; seconds: number; shots: number; poster: string | null; formats: Format[] }
export interface VersionInfo { id: string; name: string; at: number }
export interface Environment { ffmpeg: boolean; finder: boolean; ffmpegCommand: string; picture: { ok: true; label: string } | { ok: false; why: string } }

export type ChangeResult =
  | { ok: true; rev: number; project: Project }
  | { ok: false; why: 'stale' | 'invalid' | 'missing' | 'offline'; detail: string; project?: Project };

export interface ChangeRequest { rev: number; requestId: string; ops: Op[]; label?: string }

export type FilmEvent =
  | { type: 'change'; rev: number; requestId: string; by?: 'person' | 'agent' }
  | { type: 'job'; job: Job }
  | { type: 'chat' };

/** One line of a film's saved chat. `end` is set on the agent's answers: how the turn ended. */
export interface ChatLine { id: string; who: 'person' | 'agent'; text: string; at: number; tools?: Array<{ name: string; ok: boolean; summary: string }>; end?: 'done' | 'stopped' | 'error' }
export interface ChatState { lines: ChatLine[]; running: boolean; latest: string | null }

export type AgentEvent =
  | { type: 'film'; id: string }
  | { type: 'saved' }
  | { type: 'text'; delta: string }
  | { type: 'tool'; summary: string; ok: boolean }
  | { type: 'done'; reason: 'done' | 'stopped' }
  | { type: 'error'; message: string; code?: 'no_model' | 'busy' };

/** The words and the length and shapes the start page sends. Without a film id the turn makes the film. */
export interface AgentInput { projectId?: string; message: string; seconds?: number; formats?: Format[] }

const BASE = '/api/costudio';
const json = { 'content-type': 'application/json' } as const;

async function send<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { ...json, ...init?.headers } });
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

const offline = (detail: string): ChangeResult => ({ ok: false, why: 'offline', detail });

/** Films that are not in the trash, newest first. */
export async function listFilms(): Promise<{ films: FilmSummary[] }> {
  return (await send<{ films: FilmSummary[] }>('')).body;
}
export async function listTrash(): Promise<{ films: FilmSummary[] }> {
  return (await send<{ films: FilmSummary[] }>('?trash=1')).body;
}
export async function trashFilm(id: string): Promise<{ ok: boolean }> {
  const { status } = await send(`/${id}/trash`, { method: 'POST' });
  return { ok: status === 200 };
}
export async function restoreFilm(id: string): Promise<{ ok: boolean }> {
  const { status } = await send(`/${id}/restore`, { method: 'POST' });
  return { ok: status === 200 };
}
export async function duplicateFilm(id: string): Promise<{ id: string } | { error: string }> {
  const { status, body } = await send<{ film?: Project; error?: string }>(`/${id}/duplicate`, { method: 'POST' });
  return status === 201 && body.film ? { id: body.film.id } : { error: body.error ?? 'The film could not be copied.' };
}

/** The film, its jobs, and whether it exists. */
export async function readFilm(id: string): Promise<{ project: Project; jobs: Job[] } | { missing: true }> {
  const { status, body } = await send<{ film?: Project; jobs?: Job[] }>(`/${id}`);
  if (status === 404 || !body.film) return { missing: true };
  return { project: body.film, jobs: body.jobs ?? [] };
}

function changeFrom(status: number, body: { ok?: boolean; why?: string; error?: string; project?: Project }): ChangeResult {
  if (body.ok && body.project) return { ok: true, rev: body.project.rev, project: body.project };
  const why = body.why === 'gone' ? 'missing' : body.why === 'busy' ? 'stale' : body.why === 'stale' ? 'stale' : 'invalid';
  const detail = body.error ?? (status === 404 ? 'This film is gone. It may have been moved to the trash.' : 'The change could not be made.');
  return body.project ? { ok: false, why, detail, project: body.project } : { ok: false, why, detail };
}

/** One change. The rev is the one the screen last saw; a change on an older rev is refused with the present film. */
export async function change(id: string, request: ChangeRequest): Promise<ChangeResult> {
  try {
    const { status, body } = await send<{ ok?: boolean; why?: string; error?: string; project?: Project }>(`/${id}`, {
      method: 'POST',
      body: JSON.stringify({ rev: request.rev, requestId: request.requestId, ops: request.ops }),
    });
    return changeFrom(status, body);
  } catch (err) {
    return offline(err instanceof Error ? err.message : 'The change could not reach this Mac.');
  }
}

async function step(id: string, kind: 'undo' | 'redo', requestId: string): Promise<ChangeResult> {
  try {
    const { status, body } = await send<{ ok?: boolean; why?: string; error?: string; project?: Project }>(`/${id}/${kind}`, { method: 'POST', body: JSON.stringify({ requestId }) });
    return changeFrom(status, body);
  } catch (err) {
    return offline(err instanceof Error ? err.message : 'The change could not reach this Mac.');
  }
}
export const undo = (id: string, requestId: string): Promise<ChangeResult> => step(id, 'undo', requestId);
export const redo = (id: string, requestId: string): Promise<ChangeResult> => step(id, 'redo', requestId);

export async function history(id: string): Promise<{ canUndo: boolean; canRedo: boolean }> {
  const { body } = await send<{ canUndo: boolean; canRedo: boolean }>(`/${id}/history`);
  return { canUndo: !!body.canUndo, canRedo: !!body.canRedo };
}

export async function listVersions(id: string): Promise<VersionInfo[]> {
  return (await send<{ versions: VersionInfo[] }>(`/${id}/versions`)).body.versions ?? [];
}
export async function createVersion(id: string, name: string): Promise<{ ok: boolean; version?: VersionInfo }> {
  const { status, body } = await send<{ version?: VersionInfo }>(`/${id}/versions`, { method: 'POST', body: JSON.stringify({ name }) });
  return status === 201 && body.version ? { ok: true, version: body.version } : { ok: false };
}
export async function restoreVersion(id: string, versionId: string): Promise<ChangeResult> {
  try {
    const { status, body } = await send<{ ok?: boolean; why?: string; error?: string; project?: Project }>(`/${id}/versions/${versionId}/restore`, { method: 'POST' });
    return changeFrom(status, body);
  } catch (err) {
    return offline(err instanceof Error ? err.message : 'The version could not be restored.');
  }
}

/** Makes a still of one shot as a job. The picture arrives as a change event. */
export async function makePicture(id: string, shot: string, _requestId: string): Promise<{ ok: boolean; detail?: string }> {
  const { status, body } = await send<{ error?: string }>(`/${id}/jobs`, { method: 'POST', body: JSON.stringify({ kind: 'still', shot }) });
  return status === 202 ? { ok: true } : { ok: false, detail: body.error ?? 'The picture could not be made.' };
}

/** Keeps a file the person gave (a picture, a sound or a clip) as one of the film's files, and returns its hash. */
export async function uploadAsset(id: string, file: File): Promise<{ asset: string }> {
  const kind = file.type.startsWith('audio/') ? 'sound' : file.type.startsWith('video/') ? 'clip' : 'picture';
  const res = await fetch(`${BASE}/${id}/assets?kind=${kind}`, { method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file });
  const body = (await res.json().catch(() => ({}))) as { asset?: { hash: string }; error?: string };
  if (!res.ok || !body.asset) throw new Error(body.error ?? 'The file could not be kept.');
  return { asset: body.asset.hash };
}

/** Composes the film's music bed in a mood, or another version (no mood), or turns the music off. The echo is server work, so the screen reloads quietly. */
export async function setMusic(id: string, body: { mood?: MusicMood; seed?: number; off?: true }): Promise<{ ok: true } | { ok: false; detail: string }> {
  const requestId = `music-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  markServerWork(requestId);
  const { status, body: out } = await send<{ error?: string }>(`/${id}/music`, { method: 'POST', body: JSON.stringify({ ...body, requestId }) });
  return status === 200 ? { ok: true } : { ok: false, detail: out.error ?? 'The music could not be made. Try again.' };
}

/** Exports the chosen shapes, as a draft (half size) or the full film. One job per shape. */
export async function exportFilm(id: string, input: { formats: Format[]; draft: boolean; requestId: string }): Promise<{ jobs: Job[]; error?: string }> {
  const jobs: Job[] = [];
  let error: string | undefined;
  for (const format of input.formats) {
    const { status, body } = await send<{ job?: Job; error?: string }>(`/${id}/jobs`, { method: 'POST', body: JSON.stringify({ kind: 'film', format, draft: input.draft }) });
    if (status === 202 && body.job) jobs.push(body.job);
    else error = body.error ?? 'The film could not be exported.';
  }
  return error ? { jobs, error } : { jobs };
}

/** Stops one job of the film. */
export async function stopJob(id: string, jobId: string): Promise<{ ok: boolean }> {
  const { status } = await send(`/${id}/jobs`, { method: 'POST', body: JSON.stringify({ stop: jobId }) });
  return { ok: status === 200 };
}

/** Shows one of the film's files in Finder. Only on the Mac itself. */
export async function revealFile(id: string, hash: string): Promise<{ ok: boolean; error?: string }> {
  const { status, body } = await send<{ error?: string }>(`/${id}/reveal`, { method: 'POST', body: JSON.stringify({ hash }) });
  return status === 200 ? { ok: true } : { ok: false, error: body.error ?? 'Finder could not show it.' };
}

/** What this Mac can do for films: ffmpeg, a picture maker, Finder. */
export async function environment(): Promise<Environment> {
  return (await send<Environment>('/environment')).body;
}

/**
 * Asks the agent. With no projectId the turn makes the film from the sentence first, and its id comes as a `film` event. Each line
 * of the stream is one event; the request stops when the signal is aborted, and the server stops the model call too.
 */
export async function agent(input: AgentInput, onEvent: (e: AgentEvent) => void, signal?: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/agent`, { method: 'POST', headers: json, body: JSON.stringify({ ...input, ...chosenModel() }), signal });
  } catch (err) {
    if (signal?.aborted) return onEvent({ type: 'done', reason: 'stopped' });
    return onEvent({ type: 'error', message: err instanceof Error ? err.message : 'The agent could not start.' });
  }
  if (!res.body) return onEvent({ type: 'error', message: `The agent could not start (${res.status}).` });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let finished = false;
  const handle = (line: string) => {
    if (!line.trim()) return;
    const raw = JSON.parse(line) as { type: string; [k: string]: unknown };
    if (raw.type === 'film') return onEvent({ type: 'film', id: String(raw.id) });
    if (raw.type === 'saved') return onEvent({ type: 'saved' });
    if (raw.type === 'text') return onEvent({ type: 'text', delta: String(raw.delta ?? '') });
    if (raw.type === 'tool') return onEvent({ type: 'tool', summary: String(raw.summary ?? ''), ok: raw.ok !== false });
    if (raw.type === 'error') {
      finished = true;
      return onEvent({ type: 'error', message: String(raw.message ?? 'The agent stopped.'), ...(raw.code === 'no_model' || raw.code === 'busy' ? { code: raw.code } : {}) });
    }
    if (raw.type === 'done') {
      finished = true;
      if (raw.reason === 'error') return onEvent({ type: 'error', message: String(raw.message ?? 'The agent stopped.') });
      return onEvent({ type: 'done', reason: raw.reason === 'stopped' ? 'stopped' : 'done' });
    }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const parts = (pending + decoder.decode(value, { stream: true })).split('\n');
      pending = parts.pop() ?? '';
      for (const line of parts) handle(line);
    }
    handle(pending);
  } catch (err) {
    if (signal?.aborted) return onEvent({ type: 'done', reason: 'stopped' });
    return onEvent({ type: 'error', message: err instanceof Error ? err.message : 'The agent stopped.' });
  }
  if (!finished) onEvent({ type: 'done', reason: signal?.aborted ? 'stopped' : 'done' });
}

/** The film's saved chat, and whether a turn runs on it now and its latest tool line. */
export async function chatOf(id: string): Promise<ChatState> {
  const { status, body } = await send<ChatState>(`/${id}/chat`);
  if (status !== 200) throw new Error('The chat could not be read.');
  return body;
}

/** Stops the agent turn running on this film, from any window. */
export async function stopFilmTurn(id: string): Promise<{ stopped: boolean }> {
  return (await send<{ stopped: boolean }>(`/${id}/chat/stop`, { method: 'POST' })).body;
}

/** Says one line in the film's voice, kept as a file of the film. The page plays it from the asset address. */
export async function listenVoice(id: string, text: string): Promise<{ ok: boolean; asset?: string; detail?: string }> {
  const { status, body } = await send<{ asset?: string; error?: string }>(`/${id}/listen`, { method: 'POST', body: JSON.stringify({ text }) });
  return status === 201 && body.asset ? { ok: true, asset: body.asset } : { ok: false, detail: body.error ?? 'The line could not be spoken.' };
}

/** The music's duck curve of a film (duck.ts): raw 32-bit gains, one a millisecond. Empty when the film has no voice; null when it could not be read. */
export async function duckCurve(id: string): Promise<Float32Array | null> {
  const res = await fetch(`${BASE}/${id}/duck`, { cache: 'no-store' }).catch(() => null);
  if (!res || !res.ok) return null;
  return new Float32Array(await res.arrayBuffer());
}

/** Says one line in the film's voice, with the sound's real length, for the player. Null when the sound cannot be made. */
export async function listenLine(id: string, text: string, voice?: string | null): Promise<{ asset: string; seconds: number } | null> {
  const { status, body } = await send<{ asset?: string; seconds?: number }>(`/${id}/listen`, { method: 'POST', body: JSON.stringify(voice ? { text, voice } : { text }) });
  return status === 201 && body.asset && typeof body.seconds === 'number' ? { asset: body.asset, seconds: body.seconds } : null;
}

/** Changes and jobs of one film from any window. Returns the function that stops listening. */
export function subscribe(id: string, onEvent: (e: FilmEvent) => void): () => void {
  if (typeof EventSource === 'undefined') return () => undefined;
  const source = new EventSource(`${BASE}/${id}/events`);
  source.addEventListener('change', (ev) => {
    const data = JSON.parse((ev as MessageEvent).data) as { rev: number; requestId: string; by?: 'person' | 'agent' };
    onEvent({ type: 'change', rev: data.rev, requestId: data.requestId, by: data.by });
  });
  source.addEventListener('job', (ev) => {
    onEvent({ type: 'job', job: JSON.parse((ev as MessageEvent).data) as Job });
  });
  source.addEventListener('chat', () => onEvent({ type: 'chat' }));
  return () => source.close();
}

/** The real spoken length of each line that has been spoken on this Mac. A line not yet spoken has no entry. */
/** The real spoken lengths of the film's lines. `ok` is false when the app could not say: the screen tries again. */
export async function timings(id: string): Promise<{ ok: boolean; spoken: Record<string, { seconds: number; words: { text: string; start: number; end: number }[] }> }> {
  const { status, body } = await send<{ spoken?: Record<string, { seconds: number; words: { text: string; start: number; end: number }[] }> }>(`/${id}/timing`);
  return status === 200 && body.spoken ? { ok: true, spoken: body.spoken } : { ok: false, spoken: {} };
}

/** Where a file of the film can be shown from. */
export function assetUrl(id: string, asset: string): string {
  return `${BASE}/${id}/assets/${asset}`;
}

/** The clip maker's set-up state on this Mac. Reading it changes nothing. */
export async function clipSetup(): Promise<ClipSetupView | null> {
  const { status, body } = await send<ClipSetupView>('/clips/setup');
  return status === 200 && body && typeof body === 'object' && 'state' in body ? body : null;
}

/** Starts the one-time set-up. Only a yes from the person calls this; a later yes carries on where it stopped. */
export async function startClipSetup(): Promise<{ ok: boolean; detail?: string }> {
  const { status, body } = await send<{ error?: string }>('/clips/setup', { method: 'POST', body: JSON.stringify({ yes: true }) });
  return status === 200 || status === 202 ? { ok: true } : { ok: false, detail: body.error ?? 'The set-up did not start.' };
}

/** Stops the set-up. Finished steps are kept. */
export async function stopClipSetup(): Promise<{ ok: boolean }> {
  const { status } = await send('/clips/setup/stop', { method: 'POST' });
  return { ok: status === 200 };
}

/** Queues a clip of one shot. It is made from the shot's chosen still, as a job; progress comes as job events. */
export async function makeClip(id: string, shot: string, parts = 1): Promise<{ ok: boolean; detail?: string }> {
  const { status, body } = await send<{ error?: string }>(`/${id}/jobs`, { method: 'POST', body: JSON.stringify({ kind: 'clip', shot, ...(parts > 1 ? { parts } : {}) }) });
  return status === 202 ? { ok: true } : { ok: false, detail: body.error ?? 'The clip could not be made.' };
}

/** One library entry: a person, place or look, with its words and its picture when it has one. */
export interface LibraryItem { id: string; kind: 'person' | 'place' | 'look'; name: string; look: string; asset: { hash: string; ext: string; mime: string } | null; at: number }

/** The library, with the most entries it keeps. */
export async function listLibrary(): Promise<{ entries: LibraryItem[]; limit: number }> {
  const { status, body } = await send<{ entries?: LibraryItem[]; limit?: number }>('/library');
  return status === 200 ? { entries: body.entries ?? [], limit: body.limit ?? 200 } : { entries: [], limit: 200 };
}

/** Saves a shot's person, place or look to the library. The refusal words are the ones a shot gets. */
export async function saveShotToLibrary(filmId: string, shot: string, kind: LibraryItem['kind'], name: string): Promise<{ ok: true; entry: LibraryItem } | { ok: false; detail: string }> {
  const { status, body } = await send<{ ok?: boolean; entry?: LibraryItem; error?: string }>(`/${filmId}/library`, { method: 'POST', body: JSON.stringify({ action: 'save', shot, kind, name }) });
  return status === 201 && body.entry ? { ok: true, entry: body.entry } : { ok: false, detail: body.error ?? 'The entry could not be saved.' };
}

/** Uses a library entry in a film, and in a shot when one is named: one change, so one Undo takes it back. */
export async function placeLibraryEntry(filmId: string, req: { entry: string; shot?: string; rev: number; requestId: string }): Promise<ChangeResult> {
  try {
    const { status, body } = await send<{ ok?: boolean; why?: string; error?: string; rev?: number; project?: Project }>(`/${filmId}/library`, {
      method: 'POST',
      body: JSON.stringify({ action: 'use', ...req }),
    });
    if (status === 200 && body.project && typeof body.rev === 'number') return { ok: true, rev: body.rev, project: body.project };
    return changeFrom(status, body);
  } catch (err) {
    return offline(err instanceof Error ? err.message : 'The entry could not be used.');
  }
}

/** Renames an entry. A name the rule refuses comes back with its words. */
export async function renameLibraryEntry(id: string, name: string): Promise<{ ok: true } | { ok: false; detail: string }> {
  const { status, body } = await send<{ ok?: boolean; error?: string }>('/library', { method: 'PATCH', body: JSON.stringify({ id, name }) });
  return status === 200 ? { ok: true } : { ok: false, detail: body.error ?? 'The name could not be changed.' };
}

/** Removes an entry from the library. A film that used it keeps its own copy. */
export async function removeLibraryEntry(id: string): Promise<boolean> {
  const { status } = await send<unknown>(`/library?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
  return status === 200;
}

/** A library entry's picture, by its hash (served only while an entry holds it). */
export const libraryPictureUrl = (hash: string): string => `${BASE}/library/pictures/${hash}`;
