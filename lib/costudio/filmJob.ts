/**
 * Makes the film for a job: renders it (film.ts), checks what came out (check.ts), and keeps the file with the film's other
 * files, so the page can play and download it. A film that fails its own check is not handed over as finished.
 */
import { promises as fs } from 'node:fs';
import type { AssetKind } from './assets';
import { bedFileFor } from './bed';
import { checkFilm } from './check';
import { FilmJobError, renderFilm } from './film';
import type { Runner } from './jobs';
import type { Project } from './types';

export interface FilmJobEnv {
  readProject(id: string): Promise<Project | null>;
  readAsset(id: string, hash: string): Promise<{ path: string } | null>;
  storeAsset(id: string, kind: AssetKind, bytes: Uint8Array): Promise<{ ok: true; hash: string } | { ok: false; reason: string }>;
  /** The folder that keeps speech, overlays and pieces between runs, so an unchanged shot is not made twice. */
  workDirOf(id: string): string;
  /** Tests pass their own, so no film is made. */
  render?: typeof renderFilm;
  check?: typeof checkFilm;
}

/** Every file the film may need, found before the work starts: renderFilm asks for them one at a time and cannot wait. */
async function filesOf(project: Project, env: FilmJobEnv): Promise<Map<string, string>> {
  const wanted = new Set<string>();
  for (const shot of project.shots) for (const take of shot.takes) if (take.id === shot.still || take.id === shot.clip) wanted.add(take.asset);
  if (project.music.asset) wanted.add(project.music.asset);
  const found = new Map<string, string>();
  for (const hash of wanted) {
    const asset = await env.readAsset(project.id, hash);
    if (asset) found.set(hash, asset.path);
  }
  return found;
}

export function makeFilm(env: FilmJobEnv): Runner {
  const render = env.render ?? renderFilm;
  const check = env.check ?? checkFilm;
  return async (job, ctx) => {
    const project = await env.readProject(job.project);
    if (!project) return { ok: false, says: 'The film is gone.' };
    const format = job.format ?? project.formats[0] ?? '16:9';
    const draft = job.draft === true;
    const files = await filesOf(project, env);
    const workDir = env.workDirOf(project.id);
    try {
      const made = await render(
        {
          project,
          format,
          draft,
          workDir,
          assetPath: (hash) => files.get(hash) ?? null,
          // A composed bed is made again at this film's length; an uploaded file is used as it is.
          bed: (seconds) => bedFileFor(project, seconds, { workDir, assetPath: (hash) => files.get(hash) ?? null }),
        },
        { signal: ctx.signal, onStep: (says, fraction) => void ctx.says(`${says}.`, fraction) },
      );
      if (ctx.signal.aborted) return { ok: false, says: 'Stopped.' };
      await ctx.says('Checking the film.', null);
      const { findings } = await check({
        file: made.file,
        plan: made.plan,
        format,
        draft,
        stills: made.plan.placed.map((p) => !project.shots.find((s) => s.id === p.shot)?.clip),
        workDir,
        voiced: made.plan.placed.flatMap((p) => (p.words.length > 0 ? [{ shot: p.shot, start: p.words[0]!.start, end: p.words[p.words.length - 1]!.end }] : [])),
      });
      if (ctx.signal.aborted) return { ok: false, says: 'Stopped.' };
      const wrong = findings.filter((f) => f.level === 'fail').map((f) => f.text);
      if (wrong.length > 0) return { ok: false, says: `The film was made, but it did not pass its check: ${wrong.join(' ')}` };
      const saved = await env.storeAsset(project.id, 'clip', new Uint8Array(await fs.readFile(made.file)));
      if (!saved.ok) return { ok: false, says: saved.reason };
      return { ok: true, result: { asset: saved.hash, seconds: made.plan.total, bytes: made.bytes } };
    } catch (error) {
      if (ctx.signal.aborted) return { ok: false, says: 'Stopped.' };
      // These messages are written for the person (film.ts); anything else keeps the queue's own plain line.
      if (error instanceof FilmJobError) return { ok: false, says: error.message };
      throw error;
    }
  };
}
