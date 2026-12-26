import path from 'node:path';

const IMAGES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const TEXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml', 'xml', 'toml', 'ini', 'js', 'jsx', 'ts', 'tsx', 'css', 'scss', 'html', 'htm', 'svg', 'py', 'sh', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'sql', 'diff', 'patch']);

/** A type the browser may show. Anything else is served as a bare download, never as something the page could run. */
export function contentTypeOf(name: string): { type: string; inline: boolean; viewable: 'image' | 'pdf' | 'text' | null } {
  const ext = path.extname(name).slice(1).toLowerCase();
  if (IMAGES[ext]) return { type: IMAGES[ext]!, inline: true, viewable: 'image' };
  if (ext === 'pdf') return { type: 'application/pdf', inline: false, viewable: 'pdf' };
  // Text is sent as plain text, so an HTML or SVG file cannot run in the phone's origin.
  if (TEXT.has(ext)) return { type: 'text/plain; charset=utf-8', inline: false, viewable: 'text' };
  return { type: 'application/octet-stream', inline: false, viewable: null };
}

/** A Content-Disposition that is ASCII-safe, with the real name encoded for browsers that read it. */
export function dispositionOf(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
