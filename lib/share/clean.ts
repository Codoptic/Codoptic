/**
 * Removes what a picture or video carries besides its pixels before it is shared: EXIF, GPS, names, comments, XMP, editor data.
 * Raster pictures are re-encoded with sharp (which keeps the orientation by turning the pixels); SVG is cleaned as text; video is
 * remuxed by ffmpeg without its metadata. A file that cannot be cleaned is left out, never sent as it is.
 * Node-only: used by the owner's route.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { AssetBytes } from './snapshot';

const SHARP_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/** A picture with its metadata removed, or null when it cannot be cleaned (then it is left out of the copy). */
export async function cleanPicture(bytes: Buffer, mime: string): Promise<{ bytes: Buffer; mime: string } | null> {
  if (SHARP_MIME.has(mime)) {
    try {
      // rotate() applies the EXIF orientation to the pixels; without withMetadata sharp writes no metadata at all.
      const out = await sharp(bytes, { animated: false, failOn: 'none' }).rotate().toBuffer();
      return { bytes: out, mime: mime === 'image/gif' ? 'image/png' : mime };
    } catch {
      return null;
    }
  }
  if (mime === 'image/svg+xml') return cleanSvg(bytes);
  if (mime === 'video/mp4') return cleanVideo(bytes);
  return null;
}

/** SVG: comments, processing instructions, DOCTYPE, metadata, title, description and editor data go. */
export function cleanSvg(bytes: Buffer): { bytes: Buffer; mime: string } | null {
  let text = bytes.toString('utf8');
  if (!/<svg[\s>]/i.test(text)) return null;
  text = text
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(metadata|title|desc)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(metadata|title|desc)\b[^>]*\/>/gi, '')
    .replace(/\s(?:inkscape|sodipodi|xlink-|adobe|i|x|rdf|dc|cc|serif):[\w-]+\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/\sxmlns:(?:inkscape|sodipodi|rdf|dc|cc|serif|i|x|adobe)\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/<(?:inkscape|sodipodi|i|x|adobe|rdf|dc|cc):[\s\S]*?<\/(?:inkscape|sodipodi|i|x|adobe|rdf|dc|cc):[\w-]+\s*>/gi, '');
  // Names the designer gave the picture's parts (data-name and the like, titles) are not sent. Ids are renumbered, and every
  // reference to one (url(#id), href="#id") follows it, so the picture still draws the same. aria-label stays: it is a
  // description, listed to the owner before sharing.
  text = text.replace(/\sdata-[\w-]+\s*=\s*("[^"]*"|'[^']*')/gi, '').replace(/\stitle\s*=\s*("[^"]*"|'[^']*')/gi, '');
  const renamed = new Map<string, string>();
  text = text.replace(/(\sid\s*=\s*)("([^"]*)"|'([^']*)')/gi, (_match, lead: string, _quoted: string, dq?: string, sq?: string) => {
    const original = dq ?? sq ?? '';
    if (!renamed.has(original)) renamed.set(original, `p${renamed.size + 1}`);
    return `${lead}"${renamed.get(original)}"`;
  });
  for (const [original, neutral] of renamed) {
    const escaped = original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`#${escaped}(?![\\w-])`, 'g'), `#${neutral}`);
  }
  if (/<(?:script|foreignObject)\b/i.test(text) || /\s(?:inkscape|sodipodi):/i.test(text)) return null;
  return { bytes: Buffer.from(text, 'utf8'), mime: 'image/svg+xml' };
}

/** Video: ffmpeg copies the streams and drops every global and stream tag. If ffmpeg is not here, the video is left out. */
export async function cleanVideo(bytes: Buffer): Promise<{ bytes: Buffer; mime: string } | null> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-clean-'));
  const input = path.join(dir, 'in.mp4');
  const output = path.join(dir, 'out.mp4');
  try {
    writeFileSync(input, bytes, { mode: 0o600 });
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', input, '-map', '0', '-c', 'copy', '-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart', '-fflags', '+bitexact', output], { stdio: 'ignore' });
      const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      child.on('error', () => resolve(false));
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });
    if (!ok) return null;
    return { bytes: readFileSync(output), mime: 'video/mp4' };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Turns a cleaned file into the base64 form the snapshot carries. */
export function toAssetBytes(cleaned: { bytes: Buffer; mime: string }, from: Pick<AssetBytes, 'family' | 'weight' | 'style'>): AssetBytes {
  return { mime: cleaned.mime, base64: cleaned.bytes.toString('base64'), ...from };
}
