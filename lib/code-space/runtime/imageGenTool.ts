/**
 * Code Space's picture tool: `image_gen` (and `generate_image`, the old name, still accepted). Free and local pictures go
 * through lib/media; the file is written only after the edit approval gate says yes. Paid pictures are refused here, since
 * the approval card cannot show their cost yet; Tic asks with the cost shown.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolCall } from '@/lib/agent/providers';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { MODELS } from '@/lib/media/catalog';
import { readMediaSettings } from '@/lib/media/settings';
import { EXTENSION, MAX_REFERENCE_BYTES, MAX_REFERENCES, outputFormatOf, sniffImage } from '@/lib/media/sniff';
import { planImage, startIfFree } from '@/lib/media/service';
import { cancelJob, type RunnerDeps } from '@/lib/media/runner';
import { JobStore } from '@/lib/media/store';
import type { MediaProvider, OutputFormat } from '@/lib/media/types';
import { normalizeContextPath, resolveWorkspacePath } from './repoMap';
import type { CodeAgentContext, ToolExecutionResult } from './toolExecutor';

export const IMAGE_GEN_NAME = 'image_gen';
/** The old name, still accepted so saved runs and prompts keep working. */
export const LEGACY_IMAGE_GEN_NAME = 'generate_image';

const EXT_FORMAT: Record<string, OutputFormat> = { '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.webp': 'webp' };
export const IMAGE_GEN_MODEL_IDS = MODELS.filter((m) => m.tier !== 'paid').map((m) => m.id);

export type ImageGate = (call: ToolCall, ctx: CodeAgentContext, toolName: string) => Promise<ToolExecutionResult | null>;

export interface ImageGenDeps {
  store?: JobStore;
  fetch?: typeof fetch;
}

const fail = (content: string): ToolExecutionResult => ({ content, isError: true, recoverable: true });
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

export async function runImageGen(call: ToolCall, ctx: CodeAgentContext, gate: ImageGate, deps: ImageGenDeps = {}): Promise<ToolExecutionResult> {
  const name = call.name === LEGACY_IMAGE_GEN_NAME ? LEGACY_IMAGE_GEN_NAME : IMAGE_GEN_NAME;
  const prompt = str(call.input.prompt).trim();
  const rel = normalizeContextPath(str(call.input.path));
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
    baseUrlOf: (provider: MediaProvider) => (provider === 'local' ? settings.localEndpoint ?? '' : ''),
  };
  const availability = { key: (provider: MediaProvider) => resolveProviderApiKey(provider), localEndpoint: settings.localEndpoint ?? '' };

  const planned = await planImage(
    { prompt, count, format, references, size: str(call.input.size) || undefined, aspect: str(call.input.aspect) || undefined, model: str(call.input.model) || undefined },
    'code',
    { ...runner, availability },
  );
  if (!planned.ok) return fail(`${name}: ${planned.error}`);
  if (planned.planned.route.needsApproval) {
    await cancelJob(runner, planned.planned.job.id);
    return fail(`${name}: paid picture models are not available from Code Space yet, because the approval card cannot show their cost. Use a free or local model, or make the picture from Tic.`);
  }

  const blocked = await gate(call, ctx, name);
  if (blocked) {
    await cancelJob(runner, planned.planned.job.id);
    return blocked;
  }

  const job = await startIfFree(planned.planned, runner);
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
    await ctx.emitRuntime('file.created', { path: wanted, bytes: bytes.byteLength, generatedBy: job.model, jobId: job.id });
  }
  const note = replaced.length ? ` Replaced the existing ${replaced.join(', ')}.` : '';
  const ext = extensionChanged ? ' The extension was changed to match the picture bytes.' : '';
  return { content: `Saved ${written.join(', ')} (${job.model}).${note}${ext}` };
}
