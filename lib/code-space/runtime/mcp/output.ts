import { redactSecretText } from '@/lib/security/secrets';
import { cardUriOf } from '@/lib/mcpApps/uri';

/**
 * What a tool call returns to the model: no terminal colour codes, secrets redacted, and at most a fixed number of
 * bytes, keeping the head and the tail (MCP audit F5, F17). The original size is reported so the cut is never silent.
 */
export const MAX_OUTPUT_BYTES = 64 * 1024;

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

export function capOutput(text: string, maxBytes = MAX_OUTPUT_BYTES): { text: string; truncated: boolean; originalBytes: number } {
  const clean = redactSecretText(stripAnsi(text));
  const bytes = Buffer.from(clean, 'utf8');
  if (bytes.length <= maxBytes) return { text: clean, truncated: false, originalBytes: bytes.length };
  const half = Math.floor(maxBytes / 2);
  const head = bytes.subarray(0, half).toString('utf8');
  const tail = bytes.subarray(bytes.length - half).toString('utf8');
  const omitted = bytes.length - 2 * half;
  return {
    text: `${head}\n…[${omitted} bytes omitted; ${bytes.length} bytes in total]…\n${tail}`,
    truncated: true,
    originalBytes: bytes.length,
  };
}

/** Pictures a tool may hand the model: the formats a model reads, and a size cap each, so one answer cannot flood a turn. */
export const MAX_RESULT_IMAGES = 4;
export const MAX_IMAGE_BASE64_CHARS = 1_400_000;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Links a tool may hand the person on its tool line, so one answer cannot fill the line. */
export const MAX_RESULT_LINKS = 10;

export interface RenderedContent {
  text: string;
  images: Array<{ mediaType: string; data: string }>;
  /** Resource links as the server gave them; the person's view keeps only http and https ones. */
  links: Array<{ uri: string; name: string }>;
  truncated: boolean;
  originalBytes: number;
  /** The app view the tool declares, as a pointer only: the card reads the view itself, never from this text. */
  card?: { uri: string };
}

/**
 * The server's answer as the model sees it. Text is kept; pictures of a type a model reads are passed on, within limits; a resource
 * link is named by its address and never fetched; structured content is added as JSON. Every part the server wrote is data.
 */
export function renderCallContent(parts: unknown[], structured?: unknown, cardUri?: string): RenderedContent {
  const lines: string[] = [];
  const images: Array<{ mediaType: string; data: string }> = [];
  const links: Array<{ uri: string; name: string }> = [];
  for (const part of parts) {
    const block = (part ?? {}) as Record<string, unknown>;
    const type = typeof block.type === 'string' ? block.type : 'unknown';
    if (type === 'text' && typeof block.text === 'string') {
      lines.push(block.text);
    } else if (type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
      const mediaType = block.mimeType.toLowerCase();
      if (IMAGE_TYPES.has(mediaType) && block.data.length <= MAX_IMAGE_BASE64_CHARS && images.length < MAX_RESULT_IMAGES) {
        images.push({ mediaType, data: block.data });
        lines.push(`[picture ${mediaType} attached]`);
      } else {
        lines.push(`[picture ${mediaType} not shown: unsupported type, too large, or over ${MAX_RESULT_IMAGES} pictures]`);
      }
    } else if (type === 'resource_link' && typeof block.uri === 'string') {
      const name = typeof block.name === 'string' ? block.name.slice(0, 200) : '';
      lines.push(`[resource link ${block.uri.slice(0, 512)}${name ? ` (${name})` : ''}: not opened]`);
      if (links.length < MAX_RESULT_LINKS) links.push({ uri: block.uri.slice(0, 512), name });
    } else if (type === 'resource' && block.resource && typeof block.resource === 'object') {
      const inner = block.resource as Record<string, unknown>;
      lines.push(typeof inner.text === 'string' ? inner.text : `[embedded resource ${String(inner.uri ?? '').slice(0, 512)}: binary, not shown]`);
    } else {
      lines.push(`[${type} content omitted]`);
    }
  }
  if (structured !== undefined) {
    const json = JSON.stringify(structured);
    if (json !== undefined) lines.push(`Structured result: ${json}`);
  }
  const capped = capOutput(lines.join('\n'));
  const card = cardUriOf({ ui: { resourceUri: cardUri } });
  return { text: capped.text, images, links, truncated: capped.truncated, originalBytes: capped.originalBytes, ...(card ? { card: { uri: card } } : {}) };
}
