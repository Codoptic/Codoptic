/**
 * Jobs for a film: making a still, and the film and clip makers that another module registers. Each job is one file under
 * CODOPTIC_STATE_DIR/costudio/jobs, so it outlives the page and a restart. A still is made through lib/media (see still.ts),
 * which decides the route; a paid route never starts from here. At most two pictures run at once, and one when the picture
 * route is local. Film and clip jobs run one at a time.
 */
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { FORMAT_SIZE, type Format, type Job, type Project, type Shot } from './types';
import type { AssetKind } from './assets';
import type { ChangeOutcome, Who } from './store';
import { clipRequestFor } from './clips/request';

export type JobKind = Job['kind'];
export type StillResult = { ok: true; bytes: Uint8Array; by: string } | { ok: false; says: string };
/** A finished run may carry a note: a shot made in parts where a later part failed says so, and the person is told the rest is a slow move. */
export type RunOutcome = { ok: true; result?: Job['result']; note?: string; clipSeconds?: number } | { ok: false; says: string };

export interface JobEnv {
  /** The costudio folder: jobs are kept in its jobs/ folder. */
  root: string;
  readProject(id: string): Promise<Project | null>;
  changeProject(id: string, req: { rev: number; requestId: string; by: Who; ops: unknown }): Promise<ChangeOutcome>;
  storeAsset(id: string, kind: AssetKind, bytes: Uint8Array): Promise<{ ok: true; hash: string; mime: string } | { ok: false; reason: string }>;
  /** Makes one still of a shot. Built from lib/media in still.ts; tests pass their own. */
  still(signal: AbortSignal, ctx: { project: Project; shot: Shot; format: Format }): Promise<StillResult>;
  /** How many pictures may run at once: 2, or 1 when the picture route is local. */
  pictureSlots(): Promise<number>;
  /** The plain reason a clip cannot be asked for right now (not set up, or too little memory), or null when one can. Optional. */
  clipGate?(): Promise<string | null>;
}

export interface StoredJob extends Job {
  by: Who;
}

export interface RunContext {
  signal: AbortSignal;
  says(line: string, progress?: number | null): Promise<void>;
}
export type Runner = (job: StoredJob, ctx: RunContext) => Promise<RunOutcome>;

const JOB_ID = /^[a-f0-9]{16}$/;
const MAX_OTHER_AT_ONCE = 1;
const MAX_PICTURES = 2;
const newId = (bytes: number) => randomBytes(bytes).toString('hex');

export class JobQueue {
  private jobs = new Map<string, StoredJob>();
  private running = new Map<string, AbortController>();
  private runners = new Map<JobKind, Runner>();
  private bus = new EventEmitter();
  private loaded: Promise<void> | null = null;
  private pumping = false;

  constructor(private env: JobEnv) {
    this.bus.setMaxListeners(0);
    this.runners.set('still', (job, ctx) => this.runStill(job, ctx));
  }

  /** Reads the jobs kept on disk. A job that was running is waiting again, and is started once more. */
  async start(): Promise<void> {
    if (!this.loaded) this.loaded = this.load();
    await this.loaded;
    await this.pump();
  }

  private async load(): Promise<void> {
    const dir = path.join(this.env.root, 'jobs');
    let names: string[] = [];
    try {
      names = await fs.readdir(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const raw = await fs.readFile(path.join(dir, name), 'utf8').catch(() => '');
      let job: StoredJob;
      try {
        job = JSON.parse(raw) as StoredJob;
      } catch {
        continue;
      }
      if (!JOB_ID.test(job.id)) continue;
      if (job.state === 'running') {
        job = { ...job, state: 'waiting', says: 'Starting again after a restart.', progress: null };
        await this.save(job);
      }
      this.jobs.set(job.id, job);
    }
  }

  private async save(job: StoredJob): Promise<void> {
    await writeFileAtomic(path.join(this.env.root, 'jobs', `${job.id}.json`), `${JSON.stringify(job, null, 2)}\n`, 0o600);
    this.jobs.set(job.id, job);
    this.bus.emit(`job:${job.project}`, job);
  }

  /** Registers the maker for a kind other than a still, such as a film or a clip. */
  registerRunner(kind: Exclude<JobKind, 'still'>, run: Runner): void {
    this.runners.set(kind, run);
    void this.pump();
  }

  /** Calls `listener` whenever one of the film's jobs changes. Returns the way to stop listening. */
  onJobChange(projectId: string, listener: (job: StoredJob) => void): () => void {
    const name = `job:${projectId}`;
    this.bus.on(name, listener);
    return () => this.bus.off(name, listener);
  }

  get(id: string): StoredJob | undefined {
    return this.jobs.get(id);
  }

  list(projectId: string): StoredJob[] {
    return [...this.jobs.values()].filter((j) => j.project === projectId).sort((a, b) => a.at - b.at);
  }

  /** Queues a job. A still must name a shot the film has. */
  async enqueue(kind: JobKind, projectId: string, opts: { shot?: string; format?: Format; draft?: boolean; parts?: number; by: Who }): Promise<StoredJob | { error: string }> {
    const project = await this.env.readProject(projectId);
    if (!project) return { error: 'There is no such film.' };
    if (kind === 'still') {
      if (!opts.shot || !project.shots.some((s) => s.id === opts.shot)) return { error: `There is no shot "${opts.shot ?? ''}" in this film.` };
    }
    if (kind === 'clip') {
      const shot = project.shots.find((s) => s.id === opts.shot);
      if (!opts.shot || !shot) return { error: `There is no shot "${opts.shot ?? ''}" in this film.` };
      if (!shot.still) return { error: `Make the picture for "${shot.name}" first.` };
      const request = clipRequestFor(project, shot, opts.format ?? project.formats[0] ?? '16:9');
      if (!request.ok) return { error: request.says };
      const gate = (await this.env.clipGate?.()) ?? null;
      if (gate) return { error: gate };
      const same = this.list(projectId).find((j) => j.kind === 'clip' && j.shot === opts.shot && (j.state === 'waiting' || j.state === 'running'));
      if (same) return same;
    }
    if (kind === 'film') {
      if (project.shots.length === 0) return { error: 'This film has no shots yet.' };
      const bare = project.shots.filter((s) => !s.still && !s.clip).map((s) => s.name);
      if (bare.length > 0) return { error: `Make a picture first for: ${bare.join(', ')}.` };
      const format = opts.format ?? project.formats[0] ?? '16:9';
      const same = this.list(projectId).find((j) => j.kind === 'film' && j.format === format && j.draft === (opts.draft === true) && j.state === 'waiting');
      if (same) return same;
    }
    const job: StoredJob = {
      id: newId(8),
      project: projectId,
      kind,
      ...(opts.shot ? { shot: opts.shot } : {}),
      ...(kind === 'still' || kind === 'film' || kind === 'clip' ? { format: opts.format ?? project.formats[0] ?? '16:9' } : {}),
      ...(kind === 'film' ? { draft: opts.draft === true } : {}),
      ...(kind === 'clip' && opts.parts && opts.parts > 1 ? { parts: opts.parts } : {}),
      state: 'waiting',
      progress: null,
      says: 'Waiting for its turn.',
      at: Date.now(),
      by: opts.by,
    };
    await this.save(job);
    void this.pump();
    return job;
  }

  /** Stops a job: a waiting one never runs; a running one is stopped at once. */
  async stop(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || (job.state !== 'waiting' && job.state !== 'running')) return;
    this.running.get(id)?.abort();
    this.running.delete(id);
    await this.save({ ...job, state: 'stopped', says: 'Stopped.', progress: null, endedAt: Date.now() });
    void this.pump();
  }

  private async limitFor(job: StoredJob): Promise<boolean> {
    const runningStills = [...this.running.keys()].filter((id) => this.jobs.get(id)?.kind === 'still').length;
    const runningOther = this.running.size - runningStills;
    if (job.kind === 'still') {
      const slots = Math.min(MAX_PICTURES, await this.env.pictureSlots());
      return runningStills < slots && this.running.size < MAX_PICTURES + MAX_OTHER_AT_ONCE;
    }
    return runningOther < MAX_OTHER_AT_ONCE;
  }

  /** Starts waiting jobs in the order they were asked for, as far as the limits allow. */
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        // A job taken here is marked as running before the first wait, so this loop never picks it up twice.
        const waiting = [...this.jobs.values()].filter((j) => j.state === 'waiting' && !this.running.has(j.id)).sort((a, b) => a.at - b.at);
        let next: StoredJob | undefined;
        // A clip that waits for its turn does not hold up a picture asked for after it.
        for (const job of waiting) {
          if (await this.limitFor(job)) {
            next = job;
            break;
          }
        }
        if (!next) return;
        if (this.running.has(next.id) || this.jobs.get(next.id)?.state !== 'waiting') continue;
        this.running.set(next.id, new AbortController());
        void this.run(next);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async run(job: StoredJob): Promise<void> {
    const controller = this.running.get(job.id) ?? new AbortController();
    this.running.set(job.id, controller);
    await this.save({ ...job, state: 'running', says: 'Making it.', progress: null });
    const runner = this.runners.get(job.kind);
    let outcome: RunOutcome;
    if (!runner) {
      outcome = { ok: false, says: 'The film maker is not set up yet.' };
    } else {
      try {
        outcome = await runner(this.jobs.get(job.id)!, {
          signal: controller.signal,
          says: async (line, progress = null) => {
            const current = this.jobs.get(job.id);
            if (current?.state === 'running') await this.save({ ...current, says: line, progress });
          },
        });
      } catch {
        outcome = { ok: false, says: 'Something went wrong while making this. Try again.' };
      }
    }
    this.running.delete(job.id);
    const current = this.jobs.get(job.id)!;
    if (current.state === 'stopped') return void (await this.pump());
    if (outcome.ok) {
      await this.save({ ...current, state: 'done', says: outcome.note ?? 'Done.', progress: 1, ...(outcome.result ? { result: outcome.result } : {}), ...(outcome.clipSeconds ? { clipSeconds: outcome.clipSeconds } : {}), endedAt: Date.now() });
    } else {
      await this.save({ ...current, state: 'failed', says: outcome.says, progress: null, endedAt: Date.now() });
    }
    await this.pump();
  }

  private async runStill(job: StoredJob, ctx: RunContext): Promise<RunOutcome> {
    const project = await this.env.readProject(job.project);
    if (!project) return { ok: false, says: 'The film is gone.' };
    const shot = project.shots.find((s) => s.id === job.shot);
    if (!shot) return { ok: false, says: 'The shot is gone.' };
    const format = job.format ?? '16:9';
    await ctx.says('Making the picture.', 0.5);
    if (ctx.signal.aborted) return { ok: false, says: 'Stopped.' };
    const made = await this.env.still(ctx.signal, { project, shot, format });
    if (!made.ok) return { ok: false, says: made.says };
    if (ctx.signal.aborted) return { ok: false, says: 'Stopped.' };
    const saved = await this.env.storeAsset(project.id, 'picture', made.bytes);
    if (!saved.ok) return { ok: false, says: saved.reason };
    const size = FORMAT_SIZE[format];
    // A stale revision means someone else changed the film while the picture was made: read it again and send once more.
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await this.env.readProject(project.id);
      if (!current) return { ok: false, says: 'The film is gone.' };
      const outcome = await this.env.changeProject(project.id, {
        rev: current.rev,
        requestId: `still-${job.id}-${attempt}`,
        by: job.by,
        ops: [
          {
            op: 'add_take',
            shot: shot.id,
            use: true,
            take: { id: newId(6), kind: 'still', asset: saved.hash, mime: saved.mime, width: size.width, height: size.height, by: made.by, prompt: shot.picture, costCents: 0, at: Date.now() },
          },
        ],
      });
      if (outcome.ok) return { ok: true };
      if (outcome.why !== 'stale') return { ok: false, says: outcome.error };
    }
    return { ok: false, says: 'The film kept changing, so the picture was not added. Try again.' };
  }
}
