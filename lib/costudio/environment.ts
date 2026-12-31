/**
 * What this Mac can do for Costudio: is ffmpeg there (export cannot run without it), is a picture maker set up, and may the app
 * show a file in Finder. The checks are passed in, so a test can say what the Mac has.
 */
export const FFMPEG_COMMAND = 'brew install ffmpeg';

export type PictureState = { ok: true; label: string } | { ok: false; why: string };

export interface EnvironmentReport {
  ffmpeg: boolean;
  finder: boolean;
  ffmpegCommand: string;
  picture: PictureState;
}

export interface EnvironmentDeps {
  platform: string;
  hasFfmpeg: () => boolean;
  /** Resolves to the picture maker's name, or to the reason none is set up. */
  picture: () => Promise<{ label: string } | { why: string }>;
}

export async function environmentReport(deps: EnvironmentDeps): Promise<EnvironmentReport> {
  const picture = await deps.picture().catch(() => ({ why: 'The picture maker could not be checked.' }));
  return {
    ffmpeg: deps.hasFfmpeg(),
    // Finder is the Mac's own window: it only exists on macOS, and the page only offers it on the Mac itself.
    finder: deps.platform === 'darwin',
    ffmpegCommand: FFMPEG_COMMAND,
    picture: 'label' in picture ? { ok: true, label: picture.label } : { ok: false, why: picture.why },
  };
}
