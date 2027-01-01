/**
 * The ffmpeg steps that link clip parts: the last frame of a part, which the next part starts from, and the join of the parts into
 * one clip. Each part already starts one frame after the picture it was given (the program drops the still's own frames), so the
 * join adds no frame at the seam: it only joins the frames the parts kept.
 */
import { ffmpegPath, run } from '../exec';

/** The arguments that write the last frame of a clip as a picture. The file is overwritten on each frame, so the last one is kept. */
export function lastFrameArgs(file: string, png: string): string[] {
  return ['-hide_banner', '-v', 'error', '-y', '-sseof', '-1', '-i', file, '-update', '1', '-q:v', '1', png];
}

/** The arguments that join clips of one size into one, frame by frame, with no audio. */
export function joinPartsArgs(files: string[], out: string): string[] {
  const inputs = files.flatMap((f) => ['-i', f]);
  const chain = files.map((_, i) => `[${i}:v]`).join('');
  return ['-hide_banner', '-v', 'error', '-y', ...inputs, '-filter_complex', `${chain}concat=n=${files.length}:v=1:a=0[v]`, '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-an', out];
}

export async function lastFrame(file: string, png: string): Promise<void> {
  const r = await run(ffmpegPath(), lastFrameArgs(file, png), { nice: true });
  if (r.code !== 0) throw new Error(`The last frame could not be read: ${r.stderr.trim().slice(-200)}`);
}

export async function joinParts(files: string[], out: string): Promise<void> {
  const r = await run(ffmpegPath(), joinPartsArgs(files, out), { nice: true });
  if (r.code !== 0) throw new Error(`The parts could not be joined: ${r.stderr.trim().slice(-200)}`);
}
