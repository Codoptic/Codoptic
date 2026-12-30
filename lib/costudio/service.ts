/**
 * The server side of Costudio, wired once per process: the job queue (with the still maker from lib/media), and the film port
 * the agent uses. Routes call these; nothing here is in a browser.
 */
import { randomBytes } from 'node:crypto';
import { chatTurnWithToolsStream } from '@/lib/agent/providers';
import type { ChatMessage, ChatWithToolsStreamEvent } from '@/lib/agent/providers/types';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { chooseRoute, type Availability } from '@/lib/media/catalog';
import { readMediaSettings } from '@/lib/media/settings';
import { JobStore } from '@/lib/media/store';
import type { MediaProvider } from '@/lib/media/types';
import { sessionFromBody, type SessionInput } from '@/lib/research/session';
import { checkAsset } from './assets';
import { JobQueue, type JobEnv } from './jobs';
import { makeStill } from './still';
import { costudioRoot, changeProject, createProject, listProjects, readProject, storeAsset, trashProject, type ChangeOutcome, type Who } from './store';
import { planShape, type Shape } from './agent/shape';
import type { FilmPort } from './agent/tools';
import type { TurnStream } from './agent/loop';
import type { Format, Project } from './types';

let queue: Promise<JobQueue> | null = null;

async function availabilityNow(): Promise<{ availability: Availability; settings: Awaited<ReturnType<typeof readMediaSettings>> }> {
  const settings = await readMediaSettings();
  return {
    settings,
    availability: { key: (provider: MediaProvider) => resolveProviderApiKey(provider), localEndpoint: settings.localEndpoint ?? '' },
  };
}

/** How many pictures may run at once. A local picture route runs one at a time. */
async function pictureSlots(): Promise<number> {
  const { availability } = await availabilityNow();
  const route = chooseRoute({ op: 'generate', count: 1, references: [] }, availability);
  return 'error' in route || route.tier !== 'local' ? 2 : 1;
}

/** The job queue for this process. It starts once and picks up the jobs left from before a restart. */
export function jobQueue(): Promise<JobQueue> {
  if (!queue) {
    queue = (async () => {
      const store = new JobStore();
      const env: JobEnv = {
        root: costudioRoot(),
        readProject,
        changeProject: (id, req) => changeProject(id, req),
        storeAsset: (id, kind, bytes) => storeAsset(id, kind, bytes),
        still: async (signal, ctx) => {
          const { availability, settings } = await availabilityNow();
          const maker = makeStill({
            store,
            keyOf: (provider: MediaProvider) => resolveProviderApiKey(provider),
            baseUrlOf: (provider: MediaProvider) => (provider === 'local' ? settings.localEndpoint ?? '' : ''),
            availability,
            monthlyPaidCapUsd: settings.monthlyPaidCapUsd,
          });
          return maker(signal, ctx);
        },
        pictureSlots,
      };
      const q = new JobQueue(env);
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
      opts.onCreate?.(p.id);
      return p;
    },
    async remove(id) {
      await trashProject(id).catch(() => undefined);
      current = undefined;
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
    given: () => opts.words,
  };
}

export { listProjects };

/** The provider's stream for one agent turn, through the same path as Codesign and Code. */
export async function filmStream(input: SessionInput): Promise<{ ok: true; stream: TurnStream } | { ok: false; error: string }> {
  const session = await sessionFromBody(input);
  if (!session.ok) return { ok: false, error: session.error };
  const stream: TurnStream = async function* (messages: ChatMessage[], tools, signal) {
    yield* chatTurnWithToolsStream(session.session, messages, tools, { signal, usage: { kind: 'chat', agent: 'codoptic' } }) as AsyncIterable<ChatWithToolsStreamEvent>;
  };
  return { ok: true, stream };
}

/** The shape for a first message, so the agent can plan the film in the slots it is given. */
export function shapeFor(request: string): Shape {
  return planShape({ request });
}
