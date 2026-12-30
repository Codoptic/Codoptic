/**
 * The hand-off package for Code: each chosen board as an offline HTML page, the design's tokens as CSS, its pictures, and a
 * short brief. Building it changes nothing in a project and starts nothing; the person copies it into a project folder.
 */
import { boardIdsInOrder } from '../order';
import { readAsset, readDesign } from '../store';
import { bundledFontUrls } from '../fonts-read';
import { designHtml, tokenCss } from '../export/html';
import type { Design } from '../types';

export interface PackFile {
  /** A path inside the package, with forward slashes. Never absolute and never containing "..". */
  path: string;
  bytes: Buffer;
}

export interface Pack {
  files: PackFile[];
  brief: string;
}

/** Names a board's file from its name and id, so two boards never share one. */
export function boardFileName(name: string, id: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'board';
  return `${slug}-${id}.html`.replace(/[^A-Za-z0-9._-]/g, '');
}

/** `working` is the design as the agent holds it mid-turn; without it the saved design is used. */
export async function buildPack(designId: string, boardIds: string[] | undefined, working?: Design): Promise<Pack | { error: string }> {
  const design = working ?? (await readDesign(designId));
  if (!design) return { error: 'There is no such design.' };
  const chosen = boardIds?.length ? boardIds : boardIdsInOrder(design);
  const missing = chosen.filter((id) => !design.boards.some((b) => b.id === id));
  if (missing.length) return { error: `No board ${missing.join(', ')} in the design.` };
  if (chosen.length === 0) return { error: 'The design has no boards to hand off.' };

  const pictures = await pictureFiles(design);
  // The bundled fonts the design uses go in too, so the offline boards draw in the same type.
  const assets = { ...Object.fromEntries(pictures.map((p) => [p.assetId, p.dataUrl])), ...(await bundledFontUrls(design)) };
  const files: PackFile[] = [];
  for (const id of chosen) {
    const board = design.boards.find((b) => b.id === id)!;
    files.push({ path: `boards/${boardFileName(board.name, board.id)}`, bytes: Buffer.from(designHtml(design, [id], { assets, paged: false }), 'utf8') });
  }
  files.push({ path: 'tokens.css', bytes: Buffer.from(`:root { ${tokenCss(design)} }\n`, 'utf8') });
  for (const p of pictures) files.push({ path: `pictures/${p.file}`, bytes: p.bytes });
  const brief = briefFor(design, chosen, pictures.map((p) => p.file));
  files.push({ path: 'BRIEF.md', bytes: Buffer.from(brief, 'utf8') });
  return { files, brief };
}

interface PictureFile {
  assetId: string;
  file: string;
  bytes: Buffer;
  dataUrl: string;
}

async function pictureFiles(design: Design): Promise<PictureFile[]> {
  const out: PictureFile[] = [];
  for (const assetId of Object.keys(design.assets)) {
    const got = await readAsset(design.id, assetId);
    if (!got) continue;
    const ext = design.assets[assetId]?.file.split('.').pop() ?? 'bin';
    out.push({ assetId, file: `${assetId}.${ext}`, bytes: got.bytes, dataUrl: `data:${got.mime};base64,${got.bytes.toString('base64')}` });
  }
  return out;
}

/** A short brief for the coding agent. It describes the design; it asks for nothing to start. */
export function briefFor(design: Design, boardIds: string[], pictureFiles: string[]): string {
  const boards = boardIds.map((id) => {
    const b = design.boards.find((x) => x.id === id)!;
    return `- ${b.name} (${b.kind}, ${b.w} by ${b.fluid ? 'auto' : b.h} px): boards/${boardFileName(b.name, b.id)}`;
  });
  return [
    `# Hand-off: ${design.title}`,
    '',
    'Build these boards as components in this project, in the project\u2019s own style. Use the tokens in tokens.css for colour, type, space and radius, and do not add colours that are not tokens.',
    '',
    '## Boards',
    ...boards,
    '',
    pictureFiles.length ? `## Pictures\n${pictureFiles.map((f) => `- pictures/${f}`).join('\n')}\n` : '',
    '## Rules',
    '- Keep every [PLACEHOLDER] as it is: it marks a fact the design does not have yet.',
    '- Keep the words as they are unless the project asks for a change.',
    '- Nothing here starts a run. Ask for one when you are ready.',
    '',
  ].join('\n');
}
