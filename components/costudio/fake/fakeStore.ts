/**
 * An in-memory stand-in for the Costudio store, kept in localStorage so a reload keeps the films. It applies the same
 * rules as the server: every change carries the rev it was made on, undo and redo step through a history, and the pictures
 * are drawn here as simple shapes (no words in a picture). Dev only: nothing here is written to the person's Mac.
 */
import { applyOps } from '../model/applyOps';
import { FORMAT_SIZE, type Format, type Job, type Project, type Shot, type Take } from '@/lib/costudio/types';
import type { AgentEvent, ChangeRequest, ChangeResult, FilmEvent, FilmSummary } from '../api';

const KEY = 'costudio-fake-v1';
interface Film { project: Project; trashed: boolean; past: Project[]; future: Project[]; jobs: Job[]; }
interface Store { films: Record<string, Film>; ids: number }
type Listener = (e: FilmEvent) => void;

const listeners = new Map<string, Set<Listener>>();
const flags = { offline: false, ffmpeg: true };
let memory: Store | null = null;

function load(): Store {
  if (memory) return memory;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    memory = raw ? (JSON.parse(raw) as Store) : { films: {}, ids: 0 };
  } catch {
    memory = { films: {}, ids: 0 };
  }
  return memory;
}
function save() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(load()));
  } catch {
    /* a full or blocked store keeps the film in memory for this page */
  }
}
function nextId(prefix: string): string {
  const s = load();
  s.ids += 1;
  return `${prefix}${s.ids.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function emit(id: string, e: FilmEvent) {
  for (const l of listeners.get(id) ?? []) l(e);
}
function offlineCheck() {
  if (flags.offline) throw new TypeError('Failed to fetch (offline)');
}

/** A picture drawn as shapes in a colour from its words. No words are drawn in it. */
export function drawPicture(n: number, words: string): string {
  let h = 0;
  for (const c of words) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  const { width: w, height: hgt } = FORMAT_SIZE['16:9'];
  const a = `hsl(${hue} 55% 38%)`;
  const b = `hsl(${(hue + 50) % 360} 60% 22%)`;
  const shapes = [0, 1, 2].map((k) => {
    const x = (((h >> (k * 5)) % 70) + 10) / 100 * w;
    const y = (((h >> (k * 3 + 1)) % 50) + 20) / 100 * hgt;
    return `<circle cx="${x}" cy="${y}" r="${180 + k * 90}" fill="hsl(${(hue + 120 + k * 40) % 360} 70% 60%)" opacity="0.35"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${hgt}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="${w}" height="${hgt}" fill="url(#g)"/>${shapes}<circle cx="${w * 0.5}" cy="${hgt * 0.5}" r="${60 + (n % 5) * 14}" fill="#fff" opacity="0.12"/></svg>`;
  return `data:image/svg+xml;base64,${typeof btoa === 'function' ? btoa(unescape(encodeURIComponent(svg))) : ''}`;
}

function summary(id: string, f: Film): FilmSummary {
  const p = f.project;
  const poster = p.shots.find((s) => s.still)?.takes.find((t) => t.id === p.shots.find((s) => s.still)?.still)?.asset ?? null;
  return { id, title: p.title, idea: p.idea, rev: p.rev, updatedAt: p.updatedAt, seconds: p.shots.reduce((t, s) => t + s.seconds, 0), shots: p.shots.length, poster, formats: p.formats };
}

export async function listFilms(trashed: boolean): Promise<{ films: FilmSummary[] }> {
  await wait(60);
  offlineCheck();
  const films = Object.entries(load().films).filter(([, f]) => f.trashed === trashed).map(([id, f]) => summary(id, f));
  return { films: films.sort((a, b) => b.updatedAt - a.updatedAt) };
}

export async function createFilm(input: { idea: string; seconds: number; formats: Format[] }): Promise<{ id: string }> {
  await wait(120);
  offlineCheck();
  const id = nextId('f');
  const now = Date.now();
  const project: Project = {
    id, title: input.idea.trim().split(/\s+/).slice(0, 5).join(' ') || 'Untitled film', idea: input.idea.trim(), purpose: '', audience: '',
    formats: input.formats.length ? input.formats : ['16:9'], look: '', brand: { ink: '#0b1220', paper: '#ffffff', accent: '#6ee7b7', font: 'Inter' },
    references: [], shots: [], voice: { on: true, engine: 'mac', name: 'Samantha', rate: 160 }, music: { asset: null, title: '', level: 0.3 },
    captions: { on: false, style: 'plain' }, budgetCents: 0, rev: 1, createdAt: now, updatedAt: now,
  };
  const s = load();
  s.films[id] = { project, trashed: false, past: [], future: [], jobs: [] };
  s.films[id]!.project = { ...project, look: `planned for ${input.seconds} seconds` };
  save();
  return { id };
}

export async function trashFilm(id: string) {
  await wait(40);
  const f = load().films[id];
  if (!f) return { ok: false };
  f.trashed = true;
  save();
  return { ok: true };
}
export async function restoreFilm(id: string) {
  await wait(40);
  const f = load().films[id];
  if (!f) return { ok: false };
  f.trashed = false;
  save();
  return { ok: true };
}

export async function readFilm(id: string): Promise<{ project: Project; jobs: Job[] } | { missing: true }> {
  await wait(60);
  offlineCheck();
  const f = load().films[id];
  if (!f) return { missing: true };
  return { project: f.project, jobs: f.jobs };
}

export async function change(id: string, request: ChangeRequest): Promise<ChangeResult> {
  await wait(40);
  offlineCheck();
  const f = load().films[id];
  if (!f) return { ok: false, why: 'missing', detail: 'This film is gone. It may have been moved to the trash.' };
  if (request.rev !== f.project.rev) {
    return { ok: false, why: 'stale', detail: 'Someone changed this film first. The latest version is shown.', project: f.project };
  }
  const applied = applyOps(f.project, request.ops, () => nextId('s'));
  if (!applied.ok) return { ok: false, why: 'invalid', detail: applied.detail, project: f.project };
  f.past.push(f.project);
  f.future = [];
  f.project = { ...applied.project, rev: f.project.rev + 1, updatedAt: Date.now() };
  save();
  emit(id, { type: 'change', rev: f.project.rev, requestId: request.requestId });
  return { ok: true, rev: f.project.rev, project: f.project };
}

export async function step(id: string, kind: 'undo' | 'redo', requestId: string): Promise<ChangeResult> {
  await wait(40);
  offlineCheck();
  const f = load().films[id];
  if (!f) return { ok: false, why: 'missing', detail: 'This film is gone.' };
  const from = kind === 'undo' ? f.past : f.future;
  const to = kind === 'undo' ? f.future : f.past;
  const back = from.pop();
  if (!back) return { ok: false, why: 'invalid', detail: kind === 'undo' ? 'Nothing to take back.' : 'Nothing to put back.', project: f.project };
  to.push(f.project);
  f.project = { ...back, rev: f.project.rev + 1, updatedAt: Date.now() };
  save();
  emit(id, { type: 'change', rev: f.project.rev, requestId });
  return { ok: true, rev: f.project.rev, project: f.project };
}

export async function history(id: string) {
  const f = load().films[id];
  return { canUndo: !!f && f.past.length > 0, canRedo: !!f && f.future.length > 0 };
}

/** Plans shots from the sentence, one at a time, each with a picture. A shot whose words say "fail" fails, so the card shows it. */
export async function plan(id: string, requestId: string): Promise<{ ok: boolean; detail?: string }> {
  const f = load().films[id];
  if (!f) return { ok: false, detail: 'This film is gone.' };
  const count = Math.max(4, Math.min(8, Math.round(Number((f.project.look.match(/\d+/) ?? ['30'])[0]) / 5)));
  const beats = ['Opening image', 'The problem', 'Someone who notices', 'The turn', 'The fix', 'A quiet moment', 'The result', 'Closing image'];
  (async () => {
    for (let i = 0; i < count; i++) {
      await wait(900);
      const cur = load().films[id];
      if (!cur) return;
      const name = beats[i % beats.length]!;
      const picture = `${name.toLowerCase()}, soft light, wide frame${name.includes('turn') ? ' fail' : ''}`;
      const line = i === 1 ? 'Every morning the same route, the same coffee, the same window.' : '';
      const shot: Shot = { id: nextId('s'), name, scene: 'Main', picture, action: '', references: [], line, title: null, seconds: 5, move: i % 2 ? 'push_in' : 'hold', cut: 'cut', takes: [], still: null, clip: null };
      cur.past.push(cur.project);
      cur.project = { ...cur.project, shots: [...cur.project.shots, shot], rev: cur.project.rev + 1, updatedAt: Date.now() };
      save();
      emit(id, { type: 'change', rev: cur.project.rev, requestId });
      await makeStill(id, shot, requestId);
    }
  })();
  return { ok: true };
}

async function makeStill(id: string, shot: Shot, requestId: string) {
  const job = (state: Job['state'], says: string, progress: number | null): Job => ({ id: nextId('j'), project: id, kind: 'still', shot: shot.id, state, progress, says, at: Date.now() });
  const f = load().films[id];
  if (!f) return;
  const running = job('running', 'Drawing the picture', 0.2);
  f.jobs.push(running);
  emit(id, { type: 'job', job: running });
  await wait(1200);
  const cur = load().films[id];
  if (!cur) return;
  running.state = 'done';
  running.progress = 1;
  if (shot.picture.includes('fail')) {
    running.state = 'failed';
    running.says = 'The picture model is not set up on this Mac. Open Settings to add it, then Try again.';
    save();
    emit(id, { type: 'job', job: running });
    return;
  }
  const take: Take = { id: nextId('t'), kind: 'still', asset: drawPicture(cur.project.shots.findIndex((s) => s.id === shot.id) + 1, shot.picture), mime: 'image/svg+xml', width: 1920, height: 1080, by: 'fake-picture-model', prompt: shot.picture, costCents: 0, at: Date.now() };
  cur.past.push(cur.project);
  cur.project = { ...cur.project, shots: cur.project.shots.map((s) => (s.id === shot.id ? { ...s, takes: [...s.takes, take], still: take.id } : s)), rev: cur.project.rev + 1, updatedAt: Date.now() };
  save();
  emit(id, { type: 'change', rev: cur.project.rev, requestId });
  emit(id, { type: 'job', job: running });
}

export async function makePicture(id: string, shotId: string, requestId: string): Promise<{ ok: boolean; detail?: string }> {
  const f = load().films[id];
  const shot = f?.project.shots.find((s) => s.id === shotId);
  if (!f || !shot) return { ok: false, detail: 'That shot is gone.' };
  const next: Shot = { ...shot, picture: shot.picture.replace(/ fail$/, '') };
  void makeStill(id, next, requestId);
  return { ok: true };
}

export async function uploadAsset(_id: string, file: File): Promise<{ asset: string }> {
  await wait(200);
  const data = await new Promise<string>((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => bad(r.error);
    r.readAsDataURL(file);
  });
  return { asset: data };
}

export async function exportFilm(id: string, input: { formats: Format[]; draft: boolean; requestId: string }): Promise<{ jobs: Job[] }> {
  const f = load().films[id];
  if (!f) return { jobs: [] };
  if (!flags.ffmpeg) return { jobs: [] };
  const jobs: Job[] = input.formats.map((format) => ({ id: nextId('x'), project: id, kind: 'film' as const, format, draft: input.draft, state: 'running' as const, progress: 0, says: `Making ${format}`, at: Date.now() }));
  f.jobs.push(...jobs);
  save();
  for (const job of jobs) {
    void (async () => {
      for (let p = 0.1; p <= 1; p += 0.3) {
        await wait(350);
        job.progress = Math.min(1, p);
        emit(id, { type: 'job', job: { ...job } });
      }
      job.state = 'done';
      job.progress = 1;
      job.says = 'Ready';
      job.result = { asset: `${f.project.title}-${job.format}.mp4`, seconds: f.project.shots.reduce((t, s) => t + s.seconds, 0), bytes: 0 };
      save();
      emit(id, { type: 'job', job: { ...job } });
    })();
  }
  return { jobs };
}

export async function environment() {
  await wait(20);
  return { ffmpeg: flags.ffmpeg, finder: true, ffmpegCommand: 'brew install ffmpeg' };
}

export async function agent(id: string, message: string, requestId: string, onEvent: (e: AgentEvent) => void, signal?: AbortSignal): Promise<void> {
  offlineCheck();
  const reply = `I heard: ${message.trim()}. In this preview I can only say so; the film is unchanged.`;
  for (const word of reply.split(' ')) {
    if (signal?.aborted) return onEvent({ type: 'done', reason: 'stopped' });
    await wait(60);
    onEvent({ type: 'text', delta: `${word} ` });
  }
  void requestId;
  onEvent({ type: 'done', reason: 'done' });
  void id;
}

export async function listenVoice(text: string): Promise<{ ok: boolean; detail?: string }> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return { ok: false, detail: 'This browser cannot speak. The Mac voice is used in the film.' };
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  return { ok: true };
}

export function subscribe(id: string, onEvent: Listener): () => void {
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(onEvent);
  return () => set?.delete(onEvent);
}

export function assetUrl(asset: string): string {
  return asset;
}

/** Test and screenshot hooks, on window only in the browser: switch the network off, drop ffmpeg, or act as another window. */
if (typeof window !== 'undefined') {
  (window as unknown as { __costudioFake: unknown }).__costudioFake = {
    setOffline: (on: boolean) => { flags.offline = on; },
    setFfmpeg: (on: boolean) => { flags.ffmpeg = on; },
    anotherWindowChanged: (id: string) => {
      const f = load().films[id];
      if (!f) return;
      f.past.push(f.project);
      f.project = { ...f.project, rev: f.project.rev + 1, look: `${f.project.look} (edited elsewhere)` };
      save();
      emit(id, { type: 'change', rev: f.project.rev, requestId: 'another-window' });
    },
  };
}
