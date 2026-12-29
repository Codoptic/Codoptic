/** Where the Mermaid fences of a message sit. Pure: no drawing, so any path can use it, the mail and phone paths included. */
import { parseMarkdown } from './markdown';

export interface DiagramSpan {
  /** The Mermaid source inside the fence. */
  source: string;
  /** Where the whole fence, backticks included, sits in the message. */
  start: number;
  end: number;
}

/** The Mermaid fences of a message, in order, found by the same parser the words go through. */
export function mermaidSpans(message: string): DiagramSpan[] {
  const spans: DiagramSpan[] = [];
  const walk = (node: { type: string; lang?: string | null; value?: string; children?: unknown[]; position?: { start: { offset?: number }; end: { offset?: number } } }) => {
    if (node.type === 'code' && node.lang === 'mermaid' && node.value?.trim()) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) spans.push({ source: node.value, start, end });
    }
    for (const child of node.children ?? []) walk(child as typeof node);
  };
  walk(parseMarkdown(message) as never);
  return spans.sort((a, b) => a.start - b.start);
}

/** A message with each Mermaid fence replaced by `words`, for places with no picture and no diagram. */
export function withDiagramWords(message: string, words: string): string {
  let out = message;
  for (const span of [...mermaidSpans(message)].reverse()) out = `${out.slice(0, span.start)}${words}${out.slice(span.end)}`;
  return out;
}
