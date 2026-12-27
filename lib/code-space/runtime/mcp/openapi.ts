import { createHash } from 'node:crypto';
import type { McpToolAnnotations } from './annotations';
import { McpError } from './errors';

/**
 * OpenAPI 3 (JSON) operations as tools. Each operation becomes one tool with a schema for its parameters and body. A method other
 * than GET is described as changing things, and DELETE as deleting, since the file's own method is the only evidence. YAML is not
 * read: no YAML parser is a direct dependency of this app. Requests are built here; sending them is the caller's, through the same
 * address guard as a remote server.
 */

export interface OpenApiOperation {
  /** A tool name: letters, digits, dash and underscore, unique within the file. */
  tool: string;
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  summary: string;
  parameters: Array<{ name: string; in: 'path' | 'query'; required: boolean; schema: Record<string, unknown> }>;
  body?: Record<string, unknown>;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const MAX_OPERATIONS = 100;
const MAX_SPEC_BYTES = 2 * 1024 * 1024;

export function parseOpenApiJson(text: string): OpenApiOperation[] {
  if (Buffer.byteLength(text, 'utf8') > MAX_SPEC_BYTES) throw new McpError('mcp_openapi_too_large', 'the OpenAPI file is larger than 2 MB');
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new McpError('mcp_openapi_invalid', 'the OpenAPI file is not JSON; YAML files are not read in this build');
  }
  if (typeof doc.openapi !== 'string' || !doc.openapi.startsWith('3.')) throw new McpError('mcp_openapi_invalid', 'only OpenAPI 3 files are read');
  const paths = doc.paths && typeof doc.paths === 'object' ? (doc.paths as Record<string, unknown>) : {};
  const used = new Set<string>();
  const out: OpenApiOperation[] = [];
  for (const [route, item] of Object.entries(paths)) {
    if (!item || typeof item !== 'object') continue;
    for (const method of METHODS) {
      const op = (item as Record<string, unknown>)[method];
      if (!op || typeof op !== 'object') continue;
      const operation = op as Record<string, unknown>;
      const base = typeof operation.operationId === 'string' ? operation.operationId : `${method}_${route}`;
      let tool = base.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
      if (!tool) continue;
      if (used.has(tool)) tool = `${tool.slice(0, 50)}_${createHash('sha256').update(`${method} ${route}`).digest('hex').slice(0, 6)}`;
      used.add(tool);
      const params = Array.isArray(operation.parameters) ? operation.parameters : [];
      const parameters = params.flatMap((raw) => {
        const p = (raw ?? {}) as Record<string, unknown>;
        if ((p.in !== 'path' && p.in !== 'query') || typeof p.name !== 'string') return [];
        const location: 'path' | 'query' = p.in;
        return [{ name: p.name.slice(0, 64), in: location, required: location === 'path' || p.required === true, schema: asSchema(p.schema) }];
      });
      const bodySchema = (operation.requestBody as { content?: Record<string, { schema?: unknown }> } | undefined)?.content?.['application/json']?.schema;
      out.push({
        tool,
        method,
        path: route.slice(0, 300),
        summary: String(operation.summary ?? operation.description ?? `${method.toUpperCase()} ${route}`).slice(0, 300),
        parameters: parameters.slice(0, 40),
        ...(bodySchema ? { body: asSchema(bodySchema) } : {}),
      });
      if (out.length >= MAX_OPERATIONS) return out;
    }
  }
  return out;
}

function asSchema(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { type: 'string' };
}

/** The tool's description and schema as an MCP tool would show them. Methods other than GET are said to change things. */
export function operationTool(op: OpenApiOperation): { name: string; description: string; inputSchema: Record<string, unknown>; annotations: McpToolAnnotations } {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const p of op.parameters) {
    properties[p.name] = p.schema;
    if (p.required) required.push(p.name);
  }
  if (op.body) {
    properties.body = op.body;
    required.push('body');
  }
  const changes = op.method !== 'get';
  const description = `${changes ? `${op.method === 'delete' ? 'Deletes or changes' : 'Changes'} data on the API. ` : ''}${op.method.toUpperCase()} ${op.path}: ${op.summary}`;
  return {
    name: op.tool,
    description,
    inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}) },
    annotations: { readOnlyHint: !changes, ...(changes ? { destructiveHint: op.method === 'delete' } : {}), openWorldHint: true },
  };
}

/** The URL and request for one call. Path values are encoded; query values are added; a body is sent as JSON. */
export function buildOperationRequest(op: OpenApiOperation, args: Record<string, unknown>, baseUrl: string, headers: Record<string, string>): { url: string; init: RequestInit } {
  let route = op.path;
  const query = new URLSearchParams();
  for (const p of op.parameters) {
    const value = args[p.name];
    if (value === undefined) {
      if (p.required) throw new McpError('mcp_openapi_argument', `missing ${p.name}`);
      continue;
    }
    if (p.in === 'path') route = route.replace(`{${p.name}}`, encodeURIComponent(String(value)));
    else query.set(p.name, String(value));
  }
  if (/\{[^}]+\}/.test(route)) throw new McpError('mcp_openapi_argument', 'a path value is missing');
  const url = new URL(route.replace(/^\//, ''), baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  for (const [k, v] of query) url.searchParams.set(k, v);
  const init: RequestInit = { method: op.method.toUpperCase(), headers: { ...headers } };
  if (op.body && args.body !== undefined) {
    init.body = JSON.stringify(args.body);
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
  }
  return { url: url.toString(), init };
}
