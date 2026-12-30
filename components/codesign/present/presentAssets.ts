/**
 * Pictures and fonts of a design as data addresses, for a presentation frame or an editor board. The frame has no network,
 * so nothing else loads: the design's own files come from its folder, and the bundled fonts it uses come from the server by id.
 */
import { bundledFacesFor } from '@/lib/codesign/fonts';
import type { Design } from '@/lib/codesign/types';

const DATA_TYPES = /^(image\/(png|jpeg|gif|webp|svg\+xml)|font\/woff2|video\/(mp4|webm))$/;

async function dataAddress(res: Response, mime: string): Promise<string> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(binary)}`;
}

/** Reads each picture or font of the design from the design's own folder, and each bundled font it uses. A file that cannot be read is left out. */
export async function assetDataUrls(designId: string, design: Design): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const own = Object.entries(design.assets)
    .filter(([, asset]) => DATA_TYPES.test(asset.mime) && asset.mime !== 'video/mp4' && asset.mime !== 'video/webm')
    .map(async ([id, asset]) => {
      try {
        const res = await fetch(`/api/codesign/${designId}/assets/${id}`);
        if (res.ok) out[id] = await dataAddress(res, asset.mime);
      } catch {
        // A picture that cannot be read is left out of the frame, not guessed at.
      }
    });
  const bundled = bundledFacesFor(design).map(async (face) => {
    try {
      const res = await fetch(`/api/codesign/fonts/${face.id}`);
      if (res.ok) out[face.id] = await dataAddress(res, 'font/woff2');
    } catch {
      // A font that cannot be read leaves its text in the next font, and the checks say so.
    }
  });
  await Promise.all([...own, ...bundled]);
  return out;
}
