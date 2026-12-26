import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { withFileLock } from '@/lib/code-space/runtime/fileLock';
import { compile } from '@/lib/dsl/compiler';
import { runLayout } from '@/lib/layout/strategies';
import { renderSvg } from '@/lib/render/svgString';
import { diagramsFile as file, readRemote, remoteDir } from './store';
import type { DiagramPicture, PhoneDiagram } from './types';

/**
 * Saved diagrams live in the Mac's browser, which a phone cannot reach. While phone access is on, that page hands over their
 * text and this server draws them. Turning phone access off removes the copy.
 */

const PageSchema = z.strictObject({ name: z.string().max(200), dsl: z.string().max(200_000) });
const DiagramSchema = z.strictObject({ id: z.string().min(1).max(200), name: z.string().max(200), createdAt: z.number(), pages: z.array(PageSchema).min(1).max(40) });
export const ShareSchema = z.strictObject({ browser: z.string().regex(/^[\w-]{8,64}$/), diagrams: z.array(DiagramSchema).max(200) });
type Share = z.infer<typeof ShareSchema>;
/** One list for each browser, so an empty second browser does not wipe what the first one saved. */
const FileSchema = z.object({ version: z.literal(1), browsers: z.record(z.string(), z.object({ at: z.number(), diagrams: z.array(DiagramSchema) })) });
type Shared = z.infer<typeof FileSchema>;
const MAX_BROWSERS = 4;
/** Laying out runs on the server's only thread, so a very large drawing would hold up every run. */
const MAX_PARTS = 500;


async function read(): Promise<Shared> {
  try {
    return FileSchema.parse(JSON.parse(await fs.readFile(file(), 'utf8')));
  } catch {
    // Missing or damaged: the Mac's page sends the whole list again.
    return { version: 1, browsers: {} };
  }
}

/** False while phone access is off: nothing is kept then. */
export async function shareDiagrams(share: Share): Promise<boolean> {
  if (!(await readRemote()).enabled) return false;
  await fs.mkdir(remoteDir(), { recursive: true, mode: 0o700 });
  await withFileLock(file(), async () => {
    const { browsers } = await read();
    delete browsers[share.browser];
    if (share.diagrams.length) browsers[share.browser] = { at: Date.now(), diagrams: share.diagrams };
    const kept = Object.entries(browsers).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_BROWSERS);
    await writeFileAtomic(file(), JSON.stringify({ version: 1, browsers: Object.fromEntries(kept) }), 0o600);
  });
  return true;
}

/** Newest first. The same diagram in two browsers is shown once, as the browser heard from last has it. */
async function all() {
  const seen = new Map<string, Share['diagrams'][number]>();
  for (const { diagrams } of Object.values((await read()).browsers).sort((a, b) => b.at - a.at)) for (const diagram of diagrams) if (!seen.has(diagram.id)) seen.set(diagram.id, diagram);
  return [...seen.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export async function phoneDiagrams(): Promise<PhoneDiagram[]> {
  return (await all()).map(({ id, name, createdAt, pages }) => ({ id, name: name || 'Untitled diagram', createdAt, pages: pages.map((page) => page.name) }));
}

let drawn: { key: string; picture: DiagramPicture } | null = null;

export async function drawDiagram(id: string, page: number): Promise<DiagramPicture> {
  const chosen = (await all()).find((diagram) => diagram.id === id)?.pages[page];
  if (!chosen) return { problem: 'That diagram is no longer there.' };
  if (drawn?.key === chosen.dsl) return drawn.picture;
  const diagram = compile(chosen.dsl);
  const parts = diagram.nodes.length + diagram.edges.length;
  if (!diagram.nodes.length) return { problem: diagram.diagnostics.some((item) => item.severity === 'error') ? 'This diagram has an error in its text. Fix it on your Mac.' : 'This diagram is empty.' };
  if (parts > MAX_PARTS) return { problem: 'This diagram is too large to draw for the phone. Open it on your Mac.' };
  const layout = await runLayout(diagram, 'auto');
  const svg = renderSvg(diagram, layout, { withBackground: true, padding: 24 });
  const [, width, height] = /<svg[^>]* width="([\d.]+)" height="([\d.]+)"/.exec(svg) ?? [];
  const picture = { svg, width: Math.ceil(Number(width) || layout.bbox.width), height: Math.ceil(Number(height) || layout.bbox.height) };
  drawn = { key: chosen.dsl, picture };
  return picture;
}
