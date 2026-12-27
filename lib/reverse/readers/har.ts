import { addFact, type Scan } from '../scan';

const MAX_BODY_CHARS = 256 * 1024;

/**
 * The shape of a JSON value without its values: key names and types, three levels deep. Header and cookie
 * values are never read, and body values are never shown.
 */
export function shapeOf(value: unknown, depth = 0): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length === 0 ? 'array (empty)' : `array (${value.length}) of ${depth >= 2 ? '…' : shapeOf(value[0], depth + 1)}`;
  if (typeof value === 'object') {
    if (depth >= 3) return 'object';
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 30);
    return `{${entries.map(([key, item]) => `${key}: ${shapeOf(item, depth + 1)}`).join(', ')}}`;
  }
  return typeof value;
}

/** A browser network export: endpoints with method and status, and JSON body shapes. Query values are dropped. */
export function readHar(scan: Scan, file: string, text: string): void {
  const har = JSON.parse(text) as { log?: { entries?: unknown } };
  const entries = har.log?.entries;
  if (!Array.isArray(entries)) throw new Error('not a HAR file (no log.entries)');
  entries.slice(0, scan.limits.maxMembers).forEach((raw, i) => {
    const entry = raw as {
      request?: { method?: string; url?: string; postData?: { mimeType?: string; text?: string } };
      response?: { status?: number; content?: { mimeType?: string; text?: string } };
    };
    const where = `${file}:entries[${i}]`;
    const method = (entry.request?.method ?? 'GET').toUpperCase();
    const target = parseUrl(entry.request?.url ?? '');
    if (!target) return;
    const status = entry.response?.status ?? 0;
    const qs = target.keys.length ? `?${target.keys.join('&')}` : '';
    const endpoint = `${method} ${target.origin}${target.path}`;
    addFact(scan, { kind: 'har_endpoint', where, text: `${endpoint}${qs} -> ${status}`, key: endpoint, value: String(status), how: 'har: request line, query names only' });
    const responseShape = jsonShape(entry.response?.content?.text, entry.response?.content?.mimeType);
    if (responseShape) addFact(scan, { kind: 'har_shape', where: `${where}.response`, text: `${endpoint} response: ${responseShape}`, key: endpoint, value: responseShape, how: 'har: JSON body shape' });
    const requestShape = jsonShape(entry.request?.postData?.text, entry.request?.postData?.mimeType);
    if (requestShape) addFact(scan, { kind: 'har_request_shape', where: `${where}.request`, text: `${endpoint} request: ${requestShape}`, key: endpoint, value: requestShape, how: 'har: JSON body shape' });
  });
}

function parseUrl(raw: string): { origin: string; path: string; keys: string[] } | null {
  try {
    const url = new URL(raw);
    const keys = [...new Set([...url.searchParams.keys()])];
    return { origin: url.origin, path: url.pathname, keys };
  } catch {
    return null;
  }
}

function jsonShape(body: string | undefined, mime: string | undefined): string | null {
  if (!body || body.length > MAX_BODY_CHARS || !/json/i.test(mime ?? '')) return null;
  try {
    return shapeOf(JSON.parse(body));
  } catch {
    return null;
  }
}
