/**
 * A Mermaid diagram as a PNG picture, for mail and Telegram: the same Mermaid-to-DSL conversion, layout and SVG drawing the
 * app uses, rasterised on the server with resvg. Light page colours, so it reads on a white mail or chat background.
 *
 * Returns null when the picture cannot be made: a diagram kind this converter does not draw, source it cannot read, or a
 * layout that takes longer than the limit. The caller then sends the source as a code block, as before.
 */
import { Resvg } from '@resvg/resvg-js';
import { compile } from '@/lib/dsl/compiler';
import { convertMermaid } from '@/lib/import/mermaid';
import { quoteMermaidLabels } from '@/lib/markdown/mermaidLabels';
import { runLayout } from '@/lib/layout/strategies';
import { renderSvg } from '@/lib/render/svgString';
import { mermaidSpans } from './diagramSpans';

export { mermaidSpans, withDiagramWords, type DiagramSpan } from './diagramSpans';

/** Long enough for a normal diagram, short enough that a message is not held up. */
export const DIAGRAM_TIME_LIMIT_MS = 4_000;
/** Wide enough to read on a phone at double density. A wide diagram keeps that scale: its text must not shrink. */
const PIXELS_MIN = 800;
const PIXELS_MAX = 4000;
/** The font used when the picture names none: resvg takes the first installed family if this one is missing. */
const SANS = 'Arial, Helvetica, sans-serif';

export async function mermaidPng(source: string, timeLimitMs = DIAGRAM_TIME_LIMIT_MS): Promise<Buffer | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeLimitMs);
  });
  try {
    return await Promise.race([draw(source), timedOut]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function draw(source: string): Promise<Buffer | null> {
  let dsl: string;
  try {
    // Throws for a diagram kind the converter does not know, which is the "not supported" case.
    // This converter also takes a bracket inside a label for its own, so labels are quoted first.
    const converted = convertMermaid(quoteMermaidLabels(source) ?? source);
    // A statement that could not be read is missing from the picture, so the source is shown instead of a picture without it.
    if (converted.issues.some((issue) => issue.dropped)) return null;
    dsl = converted.dsl;
  } catch {
    return null;
  }
  const diagram = compile(dsl);
  if (diagram.diagnostics.some((d) => d.severity === 'error')) return null;

  const layout = await runLayout(diagram, 'auto');
  const svg = renderSvg(diagram, layout, { withBackground: true, padding: 24, mode: 'light' });
  const width = Math.min(PIXELS_MAX, Math.max(PIXELS_MIN, Math.ceil((layout.bbox.width + 48) * 2)));
  return pictureWithin((at) => Buffer.from(new Resvg(svg, {
    background: '#ffffff',
    fitTo: { mode: 'width', value: at },
    font: { loadSystemFonts: true, defaultFontFamily: SANS, sansSerifFamily: SANS },
  }).render().asPng()), width);
}

/** A picture at most this many bytes: a large diagram is drawn smaller rather than sent as a multi-megabyte attachment. */
const PNG_BYTES_MAX = 600_000;

/** The picture at the width given, drawn at a lower scale while it is too large. Null when even the smallest is too large. */
export function pictureWithin(render: (width: number) => Buffer, width: number, maxBytes = PNG_BYTES_MAX): Buffer | null {
  for (const scale of [1, 0.6, 0.4]) {
    const png = render(Math.round(width * scale));
    if (png.length <= maxBytes) return png;
  }
  return null;
}

/** Diagrams drawn for one message, at most this many: a message with more shows the rest as source. */
const MAX_DIAGRAMS = 4;

/** Pictures for the diagrams of a message, by source. A diagram that cannot be drawn maps to null. */
export async function diagramPictures(sources: string[]): Promise<Map<string, Buffer | null>> {
  const unique = [...new Set(sources)].slice(0, MAX_DIAGRAMS);
  const drawn = await Promise.all(unique.map((source) => mermaidPng(source)));
  return new Map(unique.map((source, index) => [source, drawn[index] ?? null]));
}

export type MessagePiece = { kind: 'text'; source: string } | { kind: 'diagram'; source: string; png: Buffer };

/** Said before a diagram that cannot be drawn, whose source follows it in the words. */
export const UNDRAWN_NOTE = 'This diagram can be seen in Codoptic. Its source is below.';

/**
 * A message in order, cut at each diagram that could be drawn. A diagram that cannot be drawn stays in the text as its
 * source, so the order and the words are never changed.
 */
export async function messagePieces(message: string): Promise<MessagePiece[]> {
  const spans = mermaidSpans(message);
  if (spans.length === 0) return [{ kind: 'text', source: message }];
  const pictures = await diagramPictures(spans.map((span) => span.source));
  const pieces: MessagePiece[] = [];
  let from = 0;
  let words = '';
  for (const span of spans) {
    const png = pictures.get(span.source) ?? null;
    if (!png) {
      words += `${message.slice(from, span.start)}${UNDRAWN_NOTE}\n`;
      from = span.start;
      continue;
    }
    words += message.slice(from, span.start);
    if (words.trim()) pieces.push({ kind: 'text', source: words });
    words = '';
    pieces.push({ kind: 'diagram', source: span.source, png });
    from = span.end;
  }
  words += message.slice(from);
  if (words.trim()) pieces.push({ kind: 'text', source: words });
  return pieces;
}
