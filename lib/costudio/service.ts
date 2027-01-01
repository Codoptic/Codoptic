/**
 * The server side of Costudio, wired once per process: the job queue (with the still maker from lib/media), and the film port
 * the agent uses. Routes call these; nothing here is in a browser.
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { chatTurnWithToolsStream } from '@/lib/agent/providers';
import type { ChatMessage, ChatWithToolsStreamEvent } from '@/lib/agent/providers/types';
import { chooseRoute } from '@/lib/media/catalog';
import { picturesDeps } from '@/lib/media/deps';
import { sessionFromBody, type SessionInput } from '@/lib/research/session';
import { checkAsset } from './assets';
import { addDefaultBed, setBed } from './bed';
import { JobQueue, type JobEnv } from './jobs';
import { makeFilm } from './filmJob';
import { makeStill, PAID_ONLY_LINE } from './still';
import { makeClip } from './clips/job';
import { materialiseClipRunner, spawnClipChild } from './clips/clipChild';
import { clipPythonPath, clipRoot } from './clips/plan';
import { clipModelPath, clipNotReadyReason, clipTokenizerPath, isClipReady } from './clips/setup';
import { withHeavyLock } from './clips/heavy';
import { localRunner } from '@/lib/media/localSetup';
import { environmentReport, type EnvironmentReport } from './environment';
import { processShared } from '@/lib/processShared';
import { findFfmpeg } from '@/lib/speech/paths';
import { costudioRoot, changeProject, createProject, listProjects, readAsset, readProject, storeAsset, trashProject, type ChangeOutcome, type Who } from './store';
import { planShape, type Shape } from './agent/shape';
import type { FilmPort } from './agent/tools';
import type { TurnStream } from './agent/loop';
import type { Format, Project } from './types';

let queue: Promise<JobQueue> | null = null;

/** How many pictures may run at once. A local picture route runs one at a time. */
async function pictureSlots(): Promise<number> {
  const { availability } = await picturesDeps();
  const route = chooseRoute({ op: 'generate', count: 1, references: [] }, availability);
  return 'error' in route || route.tier !== 'local' ? 2 : 1;
}

/** Why no picture can be made now, in words for the person; null when one can. Costudio never makes a still with a paid model. */
async function whyNoPicture(): Promise<string | null> {
  const { availability } = await picturesDeps();
  const route = chooseRoute({ op: 'generate', count: 1, references: [] }, availability);
  if ('error' in route) return route.error;
  return route.tier === 'paid' ? PAID_ONLY_LINE : null;
}

/** The job queue for this process. It starts once and picks up the jobs left from before a restart. */
export function jobQueue(): Promise<JobQueue> {
  if (!queue) {
    queue = (async () => {
      const env: JobEnv = {
        root: costudioRoot(),
        readProject,
        changeProject: (id, req) => changeProject(id, req),
        storeAsset: (id, kind, bytes) => storeAsset(id, kind, bytes),
        // The same settings, keys and on-this-Mac picture program as Tic and Code use, read again for each picture.
        // A picture made on this Mac waits for a clip (heavy.ts): the two never use the memory at once. Any other picture does not wait.
        still: async (signal, ctx) => {
          const make = async () => makeStill(await picturesDeps())(signal, ctx);
          if ((await pictureSlots()) > 1) return make();
          return (await withHeavyLock(make, signal)) ?? { ok: false, says: 'Stopped.' };
        },
        pictureSlots,
        clipGate: async () => clipNotReadyReason({}),
      };
      const q = new JobQueue(env);
      q.registerRunner('film', makeFilm({ readProject, readAsset, storeAsset, workDirOf: (id) => path.join(costudioRoot(), 'work', id) }));
      q.registerRunner('clip', makeClip({
        readProject,
        readAsset,
        changeProject: (id, req) => changeProject(id, req),
        storeAsset: (id, kind, bytes) => storeAsset(id, kind, bytes),
        workDirOf: (id) => path.join(costudioRoot(), 'work', id),
        stopPictures: () => localRunner().stop(),
        program: async () => {
          const modelDir = clipModelPath();
          const tokenizerDir = clipTokenizerPath();
          if (!isClipReady() || !modelDir || !tokenizerDir) return null;
          return { modelDir, tokenizerDir, python: clipPythonPath(), script: materialiseClipRunner(clipRoot()), spawn: spawnClipChild };
        },
      }));
      await q.start();
      return q;
    })();
  }
  return queue;
}

export { checkAsset };

/** The film port for one agent turn. `projectId` is the film being changed; without it the turn plans a new film. */
export function filmPort(opts: { projectId?: string; words: string; onCreate?: (id: string) => void; by?: Who }): FilmPort {
  let current: string | undefined = opts.projectId;
  const by: Who = opts.by ?? 'agent';
  return {
    async read(): Promise<Project | null> {
      return current ? readProject(current) : null;
    },
    async create(input) {
      const p = await createProject({ idea: input.idea, title: input.title, purpose: input.purpose, audience: input.audience, formats: input.formats });
      current = p.id;
      // A new film gets a composed bed, unless the words say no music.
      await addDefaultBed(p.id, `${input.idea} ${input.purpose}`).catch(() => null);
      opts.onCreate?.(p.id);
      return (await readProject(p.id)) ?? p;
    },
    async remove(id) {
      await trashProject(id).catch(() => undefined);
      current = undefined;
    },
    async setMusic(choice): Promise<ChangeOutcome> {
      if (!current) return { ok: false, why: 'gone', error: 'There is no film yet. Plan it with plan_film.' };
      return setBed(current, choice.off ? { off: true } : { mood: choice.mood });
    },
    async change(ops): Promise<ChangeOutcome> {
      if (!current) return { ok: false, why: 'gone', error: 'There is no film yet. Plan it with plan_film.' };
      const now = await readProject(current);
      if (!now) return { ok: false, why: 'gone', error: 'There is no such film.' };
      return changeProject(current, { rev: now.rev, requestId: `${by}-${randomBytes(8).toString('hex')}`, by, ops });
    },
    async makeStills(shots) {
      if (!current) return { ok: false, error: 'There is no film yet. Plan it with plan_film.' };
      const now = await readProject(current);
      if (!now) return { ok: false, error: 'There is no such film.' };
      // Said before anything is queued: otherwise the agent promises pictures whose jobs all fail a moment later.
      const why = await whyNoPicture();
      if (why) return { ok: false, error: `No picture was started. ${why}` };
      const wanted = shots ?? now.shots.filter((s) => !s.still).map((s) => s.id);
      const q = await jobQueue();
      const ids: string[] = [];
      for (const shot of wanted) {
        const job = await q.enqueue('still', current, { shot, format: now.formats[0] as Format, by });
        if ('error' in job) return { ok: false, error: job.error };
        ids.push(job.id);
      }
      return { ok: true, ids };
    },
    async makeClips(shots) {
      if (!current) return { ok: false, error: 'There is no film yet. Plan it with plan_film.' };
      const now = await readProject(current);
      if (!now) return { ok: false, error: 'There is no such film.' };
      const wanted = shots ?? now.shots.filter((s) => s.still && !s.clip).map((s) => s.id);
      if (wanted.length === 0) return { ok: false, error: 'No shot has a picture to make a clip from yet. Make the pictures first.' };
      const q = await jobQueue();
      const ids: string[] = [];
      for (const shot of wanted) {
        const job = await q.enqueue('clip', current, { shot, format: now.formats[0] as Format, by });
        if ('error' in job) return { ok: false, error: job.error };
        ids.push(job.id);
      }
      return { ok: true, ids };
    },
    pictureMaker: async () => (await whyNoPicture()) === null,
    given: () => opts.words,
  };
}

export { listProjects };

/** The provider's stream for one agent turn, through the same path as Codesign and Code. */
export async function filmStream(input: SessionInput): Promise<{ ok: true; stream: TurnStream } | { ok: false; error: string; code?: 'no_model' }> {
  const session = await sessionFromBody(input, 'costudio');
  if (!session.ok) return { ok: false, error: session.error, ...(session.code ? { code: session.code } : {}) };
  const stream: TurnStream = async function* (messages: ChatMessage[], tools, signal) {
    yield* chatTurnWithToolsStream(session.session, messages, tools, { signal, usage: { kind: 'chat', agent: 'codoptic' } }) as AsyncIterable<ChatWithToolsStreamEvent>;
  };
  return { ok: true, stream };
}

/** The shape for a first message, so the agent can plan the film in the slots it is given. */
export function shapeFor(request: string, seconds?: number): Shape {
  return planShape({ request, seconds });
}

/** What this Mac can do for films right now: ffmpeg, a picture maker, and whether Finder is here. */
export async function environmentNow(): Promise<EnvironmentReport> {
  return environmentReport({
    platform: process.platform,
    hasFfmpeg: () => findFfmpeg() !== null,
    picture: async () => {
      const deps = await picturesDeps();
      const route = chooseRoute({ op: 'generate', count: 1, references: [] }, deps.availability);
      return 'error' in route ? { why: route.error } : { label: route.model.label };
    },
  });
}

const busyFilms = processShared('costudio.busyFilms', () => new Set<string>());

/** Marks a film as having a turn running. Returns the way to finish, or null when a turn already runs on it. */
export function beginTurn(projectId: string): (() => void) | null {
  if (busyFilms.has(projectId)) return null;
  busyFilms.add(projectId);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    busyFilms.delete(projectId);
  };
}
