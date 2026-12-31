/**
 * The bytes of the bundled fonts, read on the server from the project's node_modules folder (the packages named in fonts.ts).
 * Each file is read once per process. A file that cannot be read is left out: its text then draws in the next font, and the
 * measured checks report it as a font that did not load. Nothing is fetched from the internet.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { bundledFacesFor, type BundledFace } from './fonts';
import type { Design } from './types';

const cache = new Map<string, Promise<Buffer | undefined>>();

/** The bytes of one face, or undefined when its file is not there. */
export function readBundledFace(face: BundledFace): Promise<Buffer | undefined> {
  let hit = cache.get(face.id);
  if (!hit) {
    hit = fs.readFile(path.join(/* turbopackIgnore: true */ process.cwd(), 'node_modules', face.file)).catch(() => undefined);
    cache.set(face.id, hit);
  }
  return hit;
}

/** The data address of each bundled face the design needs, keyed by the face id. A face that cannot be read is left out. */
export async function bundledFontUrls(design: Design): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    bundledFacesFor(design).map(async (face) => {
      const bytes = await readBundledFace(face);
      if (bytes) out[face.id] = `data:font/woff2;base64,${bytes.toString('base64')}`;
    }),
  );
  return out;
}
