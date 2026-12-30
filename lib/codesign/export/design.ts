/** The design as a ZIP: its document, an offline page of its boards, and its pictures. Opening it again gives the same design. */
import type { Design } from '../types';
import { makeZip, readZip } from './zip';
import { designHtml } from './html';
import { boardIdsInOrder } from '../order';

export async function designZip(design: Design, assets: Record<string, string>): Promise<Buffer> {
  const files = [
    { name: 'design.json', bytes: Buffer.from(JSON.stringify(design, null, 2), 'utf8') },
    { name: 'index.html', bytes: Buffer.from(designHtml(design, boardIdsInOrder(design), { assets, paged: true }), 'utf8') },
  ];
  for (const [id, url] of Object.entries(assets)) {
    const m = /^data:image\/(png|jpeg|gif|webp);base64,(.*)$/.exec(url);
    if (!m || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
    files.push({ name: `assets/${id}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`, bytes: Buffer.from(m[2] ?? '', 'base64') });
  }
  return makeZip(files);
}

/** Reads a design ZIP made by designZip. Anything that is not a design document is refused, not guessed at. */
export function designFromZip(zip: Buffer): Design {
  const entry = readZip(zip).find((f) => f.name === 'design.json');
  if (!entry) throw new Error('This ZIP has no design.json, so it is not a Codesign design.');
  const parsed: unknown = JSON.parse(entry.bytes.toString('utf8'));
  if (!parsed || typeof parsed !== 'object') throw new Error('design.json is not a design.');
  const d = parsed as Partial<Design>;
  if (d.format !== 1 || typeof d.id !== 'string' || !Array.isArray(d.boards) || !Array.isArray(d.pages)) {
    throw new Error('design.json is not a Codesign design of a format this version can open.');
  }
  return d as Design;
}
