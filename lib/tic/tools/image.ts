/**
 * Tic's picture tool: `image_gen`. Makes pictures from words, or edits pictures in Tic's folder, through lib/media. A free or
 * local model is used when it can; a paid model asks first, with the model and the cost shown. A private chat may use only
 * the local runner. The picture is saved in Tic's folder, and its path is returned.
 */
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ToolSpec } from '@/lib/agent/providers/types';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { chooseRoute, MODELS, type Route } from '@/lib/media/catalog';
import { readMediaSettings } from '@/lib/media/settings';
import { PICTURE_RULES_FOR_MODEL, screenPrompt } from '@/lib/media/safety';
import { EXTENSION, MAX_REFERENCE_BYTES, MAX_REFERENCES, MIME, outputFormatOf, sniffImage } from '@/lib/media/sniff';
import { planImage, startIfFree } from '@/lib/media/service';
import { approveJob, runJob, type RunnerDeps } from '@/lib/media/runner';
import { JobStore, type JobRecord } from '@/lib/media/store';
import { markMadeFile, markMadeFolder } from '../store';
import type { MediaProvider } from '@/lib/media/types';
import { ticFilesFolder } from './work';
import { addLiveJob } from '../live';
import type { TicFile } from '../types';
import { object, text, type TicTool, type ToolAction, type ToolOutcome } from '../tool';
import { localEndpointFor, localRunner } from '@/lib/media/localSetup';

const spec: ToolSpec = {
  name: 'image_gen',
  description:
    `Make a picture from words, or edit pictures in Tic’s folder, and save it there. A free or local model is used when it can be. A paid model asks the person first, with its cost. In a private chat only the local picture runner is used. ${PICTURE_RULES_FOR_MODEL}`,
  inputSchema: object({
    prompt: { type: 'string', description: 'What the picture shows.' },
    references: { type: 'array', items: { type: 'string' }, description: 'Up to 8 pictures in Tic’s folder to edit or copy the style of.' },
    count: { type: 'number', description: '1 to 4 pictures.' },
    size: { type: 'string', description: 'Optional, e.g. 1024x768.' },
  }, ['prompt']),
};

export interface ImageToolDeps {
  store?: JobStore;
  fetch?: typeof fetch;
  folder?: string;
}

const fail = (message: string): ToolOutcome => ({ text: message, failed: true });

/** Only the local runner, for a private chat. */
const LOCAL_MODELS = MODELS.filter((m) => m.provider === 'local');

const money = (usd: number): string => `$${usd.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;

type Planned = { ok: true; route: Route; count: number } | { ok: false; error: string };

async function plan(input: Record<string, unknown>, privateChat: boolean): Promise<Planned> {
  const count = typeof input.count === 'number' ? Math.floor(input.count) : 1;
  const settings = await readMediaSettings();
  const avail = { key: (provider: MediaProvider) => resolveProviderApiKey(provider), localEndpoint: localEndpointFor(settings) };
  const refs = Array.isArray(input.references) ? input.references.length : 0;
  const route = chooseRoute({ op: refs ? 'edit' : 'generate', references: Array.from({ length: refs }, () => new Uint8Array()), count: count || 1 }, avail, privateChat ? LOCAL_MODELS : MODELS);
  if ('error' in route) return { ok: false, error: privateChat ? 'In a private chat Tic only makes pictures on this Mac, and no local picture runner is set up. Add one in Settings, or ask again outside a private chat.' : route.error };
  return { ok: true, route, count: count || 1 };
}

export function imageTools(deps: ImageToolDeps = {}): TicTool[] {
  const folder = ticFilesFolder(deps.folder);
  const store = deps.store ?? new JobStore();

  const runnerFor = async (): Promise<RunnerDeps> => {
    const settings = await readMediaSettings();
    return {
      store,
      fetch: deps.fetch,
      keyOf: (provider: MediaProvider) => resolveProviderApiKey(provider),
      baseUrlOf: (provider: MediaProvider) => (provider === 'local' ? localEndpointFor(settings) : ''),
      ensureLocal: () => localRunner().acquire(),
    };
  };

  return [{
    spec,
    describe: (input) => ({ kind: 'change', target: text(input.prompt, 60), preview: `Make a picture: ${text(input.prompt, 300)}` }),
    async assess(input): Promise<ToolAction> {
      const planned = await plan(input, false);
      if (!planned.ok) return { kind: 'change', target: 'picture', preview: planned.error, why: planned.error };
      const { route, count } = planned;
      const label = route.model.label;
      if (route.tier !== 'paid') {
        return { kind: 'change', target: label, preview: `Make ${count} picture${count === 1 ? '' : 's'} with ${label} and save ${count === 1 ? 'it' : 'them'} in your Tic folder.` };
      }
      const cost = route.estimate.totalUsd === null ? 'The price is not confirmed, so the cost is unknown.' : `The estimated cost is ${money(route.estimate.totalUsd)} (${count} picture${count === 1 ? '' : 's'}). It will not go above that without asking again.`;
      return { kind: 'reach', target: label, sends: 'words', preview: `Send the words to ${label}, a paid model, to make ${count} picture${count === 1 ? '' : 's'}. ${cost}` };
    },
    async run(input, context): Promise<ToolOutcome> {
      const privateChat = context.private === true || context.incognito === true;
      const prompt = text(input.prompt, 4000);
      if (!prompt) return fail('Say what picture to make.');
      const screen = screenPrompt(prompt);
      if (!screen.ok) return fail(screen.reason);
      const planned = await plan(input, privateChat);
      if (!planned.ok) return fail(planned.error);
      const deps2 = await runnerFor();
      const settingsNow = await readMediaSettings();
      const refs: Uint8Array[] = [];
      for (const rel of Array.isArray(input.references) ? input.references.slice(0, MAX_REFERENCES) : []) {
        const read = await readInside(folder, String(rel));
        if (!read.ok) return fail(read.why);
        refs.push(read.bytes);
      }
      const result = await planImage(
        { prompt, count: planned.count, size: text(input.size, 40) || undefined, references: refs, format: 'png', model: planned.route.model.id },
        'tic',
        { ...deps2, availability: { key: (p) => resolveProviderApiKey(p), localEndpoint: localEndpointFor(settingsNow) }, monthlyPaidCapUsd: settingsNow.monthlyPaidCapUsd },
      );
      if (!result.ok) return fail(result.error);
      await deps2.store.save({ ...result.planned.job, destination: { kind: 'tic', ticId: context.ticId, private: privateChat, via: context.via } });
      // The chat shows this job's line while the picture is made.
      addLiveJob(context.ticId, result.planned.job.id);
      let job: JobRecord;
      if (result.planned.route.needsApproval) {
        // Tic's own approval asked for this call with the cost on the card: that is the one approval for this job.
        const cap = result.planned.route.estimate.totalUsd;
        await approveJob(deps2, result.planned.job.id, cap);
        job = await runJob(deps2, result.planned.job.id);
      } else {
        job = await startIfFree(result.planned, deps2);
      }
      if (job.status !== 'done') return fail(`The picture was not made: ${job.error ?? job.progress}`);
      const saved: string[] = [];
      // The images folder is Tic's own when Tic creates it in a conversation that is not private (see folder marks in store.ts).
      const imagesDir = path.join(folder, 'images');
      const existed = existsSync(imagesDir);
      await mkdir(imagesDir, { recursive: true, mode: 0o700 });
      if (!existed && !privateChat) await markMadeFolder(context.ticId, imagesDir, context.untrusted !== false);
      const files: TicFile[] = [];
      for (const [index, output] of job.outputs.entries()) {
        const bytes = new Uint8Array(await readFile(output.file));
        const type = outputFormatOf(bytes);
        if (!type) return fail('The picture bytes do not match a PNG, JPEG or WebP, so nothing was saved.');
        const rel = path.posix.join('images', `${job.id}-${index + 1}.${EXTENSION[type]}`);
        await writeFile(path.join(folder, rel), bytes, { mode: 0o600 });
        // A picture Tic made keeps the mark of the conversation it was made in (its prompt may hold private words).
        await markMadeFile(context.ticId, path.join(folder, rel), { private: privateChat, outside: context.untrusted !== false });
        saved.push(rel);
        files.push({ path: rel, mime: MIME[type], name: path.posix.basename(rel), size: bytes.length, job: job.id });
      }
      // private: the prompt can hold private words, so the reply is kept on this Mac.
      return { text: `Made ${saved.length} picture${saved.length === 1 ? '' : 's'} with ${job.model}, saved in your Tic folder: ${saved.join(', ')}.`, private: true, files };
    },
  }];
}

/** A picture inside Tic's folder, with no links and no way out of the folder. */
async function readInside(folder: string, rel: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; why: string }> {
  if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) return { ok: false, why: `Use a picture inside your Tic folder: ${rel}` };
  const full = path.join(folder, rel);
  const info = await lstat(full).catch(() => null);
  if (!info || info.isSymbolicLink() || !info.isFile()) return { ok: false, why: `There is no picture called ${rel} in your Tic folder.` };
  if (info.size > MAX_REFERENCE_BYTES) return { ok: false, why: `${rel} is larger than 10 MB.` };
  const bytes = new Uint8Array(await readFile(full));
  if (!sniffImage(bytes)) return { ok: false, why: `${rel} is not a PNG, JPEG, WebP or GIF picture.` };
  return { ok: true, bytes };
}

