/**
 * What the player draws over each shot: its caption cues and its title, worked out with the same rules as the exported film
 * (overlayRules.ts). A caption's times are measured from the start of its shot, as the film measures them.
 */
import { captionCues, captionOptions, titleBox, titleLines, titleWrap, type CaptionCue } from '@/lib/costudio/overlayRules';
import type { Format, Placed, Project } from '@/lib/costudio/types';

export interface ShotOverlays {
  cues: CaptionCue[];
  /** The title's lines, or null when the shot has no title. */
  title: string[] | null;
}

/** The captions and title of every shot in the film, in the film's own time. Empty for a shot with neither. */
export function overlaysByShot(project: Pick<Project, 'shots' | 'captions' | 'title'>, placed: Placed[], format: Format): Map<string, ShotOverlays> {
  const out = new Map<string, ShotOverlays>();
  for (const p of placed) {
    const shot = project.shots.find((s) => s.id === p.shot);
    if (!shot) continue;
    const words = project.captions.on && p.words.length > 0
      ? p.words.map((w) => ({ text: w.text, start: w.start - p.start, end: w.end - p.start }))
      : [];
    const cues = words.length > 0 ? captionCues(words, captionOptions(format, project.captions.style)) : [];
    const text = shot.title?.text.trim() ?? '';
    const title = text ? titleLines(text, titleWrap(format)) : null;
    out.set(p.shot, { cues, title });
  }
  return out;
}

/**
 * The size of a title's type as CSS, in the frame's own units: the share of the height the film uses, but no wider than the plate
 * may be for its longest line. The film shrinks a title that is too wide; this keeps the same width rule in one formula.
 */
export function titleTypeCss(lines: string[]): string {
  const { typeShareOfHeight, maxWidthShare } = titleBox();
  const longest = Math.max(1, ...lines.map((l) => l.length));
  return `min(${(typeShareOfHeight * 100).toFixed(2)}cqh, calc(${(maxWidthShare * 100).toFixed(2)}cqw / ${(longest * 0.55).toFixed(2)}))`;
}
