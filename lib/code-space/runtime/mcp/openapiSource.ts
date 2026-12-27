import { createPinnedFetch } from './ssrf';
import { McpError } from './errors';
import { operationTool, parseOpenApiJson, type OpenApiOperation } from './openapi';

/**
 * Reads an OpenAPI 3 document from an https address, through the same address guard as a remote server (no private or loopback
 * answers, no redirects followed by hand). Only JSON is read: no YAML parser is a direct dependency of the app.
 */

const MAX_BYTES = 2 * 1024 * 1024;

export interface OpenApiListing {
  title: string;
  /** The first server address the document names, or null when it names none. */
  documentBase: string | null;
  /** True when the document's base address is not on the same host as the address it was read from: the person confirms it. */
  baseNeedsConfirmation: boolean;
  operations: Array<Pick<OpenApiOperation, 'tool' | 'method' | 'path' | 'summary'> & { changes: boolean }>;
}

export async function readOpenApiListing(address: string, fetchFn: (input: string | URL, init?: RequestInit) => Promise<Response> = createPinnedFetch({})): Promise<OpenApiListing> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new McpError('mcp_openapi_address', 'the address is not a valid URL');
  }
  if (url.protocol !== 'https:') throw new McpError('mcp_openapi_address', 'only an https address is read; download the file and use its JSON');
  if (url.username || url.password) throw new McpError('mcp_openapi_address', 'the address must not carry a user name or password');
  const response = await fetchFn(url, { headers: { accept: 'application/json' } }).catch(() => {
    throw new McpError('mcp_openapi_fetch', 'the document could not be read from that address');
  });
  if (!response.ok) throw new McpError('mcp_openapi_fetch', `the address answered ${response.status}`);
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > MAX_BYTES) throw new McpError('mcp_openapi_too_large', 'the OpenAPI file is larger than 2 MB');
  const text = await response.text();
  const operations = parseOpenApiJson(text);
  const doc = JSON.parse(text) as { info?: { title?: unknown }; servers?: Array<{ url?: unknown }> };
  const first = typeof doc.servers?.[0]?.url === 'string' ? (doc.servers[0].url as string) : null;
  let documentBase: string | null = null;
  let baseNeedsConfirmation = false;
  if (first) {
    try {
      const base = new URL(first, url);
      documentBase = base.toString();
      baseNeedsConfirmation = base.origin !== url.origin;
    } catch {
      documentBase = null;
    }
  }
  return {
    title: typeof doc.info?.title === 'string' ? doc.info.title.slice(0, 120) : url.hostname,
    documentBase,
    baseNeedsConfirmation,
    operations: operations.map((op) => {
      const tool = operationTool(op);
      return { tool: op.tool, method: op.method, path: op.path, summary: op.summary, changes: tool.annotations.readOnlyHint !== true };
    }),
  };
}
