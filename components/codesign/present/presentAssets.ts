/** Pictures and fonts of a design as data addresses, for a presentation frame. The frame has no network, so nothing else loads. */
import type { Design } from '@/lib/codesign/types';

const DATA_TYPES = /^(image\/(png|jpeg|gif|webp|svg\+xml)|font\/woff2|video\/(mp4|webm))$/;

/** Reads each picture or font of the design from the design's own folder. A file that cannot be read is left out. */
export async function assetDataUrls(designId: string, design: Design): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    Object.entries(design.assets)
      .filter(([, asset]) => DATA_TYPES.test(asset.mime) && asset.mime !== 'video/mp4' && asset.mime !== 'video/webm')
      .map(async ([id, asset]) => {
        try {
          const res = await fetch(`/api/codesign/${designId}/assets/${id}`);
          if (!res.ok) return;
          const bytes = new Uint8Array(await res.arrayBuffer());
          let binary = '';
          for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          out[id] = `data:${asset.mime};base64,${btoa(binary)}`;
        } catch {
          // A picture that cannot be read is left out of the frame, not guessed at.
        }
      }),
  );
  return out;
}
