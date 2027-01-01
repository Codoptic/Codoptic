/**
 * Code Space's picture tool: `image_gen` (and `generate_image`, the old name, still accepted). Free and local pictures go
 * through lib/media; the file is written only after the edit approval gate says yes. Paid pictures are refused here, since
 * the approval card cannot show their cost yet; Tic asks with the cost shown.
 */
import { promises as fs } from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pictureNameFor } from '@/lib/media/pictureName';
import type { ToolCall } from '@/lib/agent/providers';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { MODELS } from '@/lib/media/catalog';
import { readMediaSettings } from '@/lib/media/settings';
import { EXTENSION, MAX_REFERENCE_BYTES, MAX_REFERENCES, outputFormatOf, sniffImage } from '@/lib/media/sniff';
import { planImage, startIfFree } from '@/lib/media/service';
import { recordRunPictures } from '@/lib/media/runPictures';
import { approveJob, cancelJob, runJob, type RunnerDeps } from '@/lib/media/runner';
import { JobStore, type JobRecord } from '@/lib/media/store';
import type { MediaProvider, OutputFormat } from '@/lib/media/types';
import { normalizeContextPath, resolveWorkspacePath } from './repoMap';
import type { CodeAgentContext, ToolExecutionResult } from './toolExecutor';
import { localEndpointFor, localRunner } from '@/lib/media/localSetup';

export const IMAGE_GEN_NAME = 'image_gen';
/** The old name, still accepted so saved runs and prompts keep working. */
export const LEGACY_IMAGE_GEN_NAME = 'generate_image';

const EXT_FORMAT: Record<string, OutputFormat> = { '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.webp': 'webp' };
export const IMAGE_GEN_MODEL_IDS = MODELS.filter((m) => m.tier !== 'paid').map((m) => m.id);

export type ImageGate = (call: ToolCall, ctx: CodeAgentContext, toolName: string, reason?: string, options?: { everyTime?: boolean; always?: boolean }) => Promise<ToolExecutionResult | null>;

export interface ImageGenDeps {
  store?: JobStore;
  fetch?: typeof fetch;
}

const fail = (content: string): ToolExecutionResult => ({ content, isError: true, recoverable: true });
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

export async function runImageGen(call: ToolCall, ctx: CodeAgentContext, gate: ImageGate, deps: ImageGenDeps = {}): Promise<ToolExecutionResult> {
  const name = call.name === LEGACY_IMAGE_GEN_NAME ? LEGACY_IMAGE_GEN_NAME : IMAGE_GEN_NAME;
  const prompt = str(call.input.prompt).trim();
  const given = str(call.input.path);
  // A folder (or a path with no file name) gets its picture named from the request, in that folder.
  const folder = /[\\/]$/.test(given.trim()) || (given.trim() !== '' && path.posix.extname(normalizeContextPath(given)) === '') ? normalizeContextPath(given) : null;
  const rel = folder === null ? normalizeContextPath(given) : normalizeContextPath(path.posix.join(folder || 'images', pictureNameFor(prompt, 'png', (candidate) => existsSync(path.join(ctx.root, folder || 'images', candidate)))));
  if (!prompt || !rel) return fail(`${name} requires "prompt" and "path".`);
  const format = EXT_FORMAT[path.posix.extname(rel).toLowerCase()];
  if (!format) return fail(`${name} writes PNG, JPEG or WebP; use a .png, .jpg, .jpeg or .webp path.`);
  const count = Number.isInteger(call.input.count) ? (call.input.count as number) : 1;
  const refPaths = Array.isArray(call.input.reference_paths) ? call.input.reference_paths.map(str).filter(Boolean) : [];
  if (refPaths.length > MAX_REFERENCES) return fail(`Use at most ${MAX_REFERENCES} reference pictures.`);

  // Every path is resolved inside the workspace, and a leaf symlink is refused before anything is generated.
  const targetRel = rel;
  const parentRel = path.posix.dirname(targetRel);
  const parentAbs = await resolveWorkspacePath(ctx.root, parentRel === '.' ? '' : parentRel, { allowMissing: true });
  if (!parentAbs) return fail(`${name} path escapes the workspace: ${rel}`);
  const leafAbs = await resolveWorkspacePath(ctx.root, targetRel, { allowMissing: true });
  if (!leafAbs) return fail(`${name} path escapes the workspace: ${rel}`);
  const leaf = await fs.lstat(leafAbs).catch(() => null);
  if (leaf?.isSymbolicLink()) return fail(`${name} will not write through a link: ${rel}`);

  const references: Uint8Array[] = [];
  for (const refRel of refPaths) {
    const abs = await resolveWorkspacePath(ctx.root, normalizeContextPath(refRel));
    if (!abs) return fail(`${name} reference path escapes the workspace: ${refRel}`);
    const info = await fs.stat(abs).catch(() => null);
    if (!info?.isFile()) return fail(`${name} reference is not a file: ${refRel}`);
    if (info.size > MAX_REFERENCE_BYTES) return fail(`${refRel} is larger than 10 MB.`);
    const bytes = new Uint8Array(await fs.readFile(abs));
    if (!sniffImage(bytes)) return fail(`${refRel} is not a PNG, JPEG, WebP or GIF picture.`);
    references.push(bytes);
  }

  const store = deps.store ?? new JobStore();
  const settings = await readMediaSettings();
  const runner: RunnerDeps = {
    store,
    fetch: deps.fetch,
    keyOf: (provider: MediaProvider) => resolveProviderApiKey(provider),
    baseUrlOf: (provider: MediaProvider) => (provider === 'local' ? localEndpointFor(settings) : ''),
    ensureLocal: () => localRunner().acquire(),
  };
  const availability = { key: (provider: MediaProvider) => resolveProviderApiKey(provider), localEndpoint: localEndpointFor(settings) };

  const planned = await planImage(
    { prompt, count, format, references, size: str(call.input.size) || undefined, aspect: str(call.input.aspect) || undefined, model: str(call.input.model) || undefined },
    'code',
    { ...runner, availability, monthlyPaidCapUsd: settings.monthlyPaidCapUsd },
  );
  if (!planned.ok) return fail(`${name}: ${planned.error}`);
  await runner.store.save({ ...planned.planned.job, destination: { kind: 'code', rootPath: ctx.root, runId: ctx.runId, rel: rel } });
  const route = planned.planned.route;
  if (route.needsApproval) {
    // Paid always asks, every time. The card shows the model, the number of pictures and the cost; approval runs only these arguments.
    const cost = route.estimate.totalUsd === null ? 'price not known' : `estimated cost $${route.estimate.totalUsd}`;
    const reason = `Paid picture: ${route.estimate.count} picture${route.estimate.count === 1 ? '' : 's'} with ${route.model.label} (${route.model.id}), ${cost}. The words are sent to the provider.`;
    const blockedPaid = await gate(call, ctx, name, reason, { everyTime: true, always: true });
    if (blockedPaid) {
      await cancelJob(runner, planned.planned.job.id);
      return blockedPaid;
    }
    // Binds the approval to what was shown: the same model and cost must still hold when the person says yes.
    const again = await planImage(
      { prompt, count, format, references, size: str(call.input.size) || undefined, aspect: str(call.input.aspect) || undefined, model: str(call.input.model) || undefined },
      'code',
      { ...runner, availability, monthlyPaidCapUsd: settings.monthlyPaidCapUsd },
    );
    await cancelJob(runner, planned.planned.job.id);
    if (!again.ok) return fail(`${name}: ${again.error}`);
    if (again.planned.route.model.id !== route.model.id || again.planned.route.estimate.totalUsd !== route.estimate.totalUsd) {
      await cancelJob(runner, again.planned.job.id);
      return fail(`${name}: the model or the cost changed after you were asked, so nothing was sent. Ask again.`);
    }
    await approveJob(runner, again.planned.job.id, route.estimate.totalUsd);
    await ctx.emit({ type: 'tool_job', tool: name, jobId: again.planned.job.id });
    const approved = await runJob(runner, again.planned.job.id);
    return finishWrites(approved, targetRel, ctx, name, format);
  }

  const blocked = await gate(call, ctx, name);
  if (blocked) {
    await cancelJob(runner, planned.planned.job.id);
    return blocked;
  }

  await ctx.emit({ type: 'tool_job', tool: name, jobId: planned.planned.job.id });
  const job = await startIfFree(planned.planned, runner);
  return finishWrites(job, targetRel, ctx, name, format);
}

async function finishWrites(job: JobRecord, targetRel: string, ctx: CodeAgentContext, name: string, format: OutputFormat): Promise<ToolExecutionResult> {
  if (job.status !== 'done') return fail(`${name} ${job.status === 'refused' ? 'was refused by the provider' : 'failed'}: ${job.error ?? job.progress}`);

  const written: string[] = [];
  const replaced: string[] = [];
  let extensionChanged = false;
  for (const [index, output] of job.outputs.entries()) {
    const bytes = new Uint8Array(await fs.readFile(output.file));
    const real = outputFormatOf(bytes);
    if (!real) return fail(`${name}: the picture bytes do not match a PNG, JPEG or WebP, so nothing was written.`);
    const base = targetRel.replace(/\.[^./]+$/, '');
    const suffix = job.outputs.length > 1 ? `-${index + 1}` : '';
    const wanted = `${base}${suffix}.${EXTENSION[real]}`;
    if (EXTENSION[real] !== EXTENSION[format]) extensionChanged = true;
    const abs = await resolveWorkspacePath(ctx.root, wanted, { allowMissing: true });
    if (!abs) return fail(`${name} path escapes the workspace: ${wanted}`);
    const existing = await fs.lstat(abs).catch(() => null);
    if (existing?.isSymbolicLink()) return fail(`${name} will not write through a link: ${wanted}`);
    if (existing) replaced.push(wanted);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, bytes);
    written.push(wanted);
    recordRunPictures(ctx.runId, ctx.root, [wanted]);
    await ctx.emitRuntime('file.created', { path: wanted, bytes: bytes.byteLength, generatedBy: job.model, jobId: job.id });
  }
  const note = replaced.length ? ` Replaced the existing ${replaced.join(', ')}.` : '';
  const ext = extensionChanged ? ' The extension was changed to match the picture bytes.' : '';
  return { content: `Saved ${written.join(', ')} (${job.model}).${note}${ext}`, saved: written };
}
