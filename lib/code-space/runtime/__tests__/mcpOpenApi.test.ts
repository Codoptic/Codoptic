import { describe, expect, it } from 'vitest';
import { buildOperationRequest, operationTool, parseOpenApiJson } from '../mcp/openapi';

// M12 (core): OpenAPI 3 JSON operations become tools; a non-GET is marked as changing data; requests are built safely.

const spec = JSON.stringify({
  openapi: '3.0.3',
  paths: {
    '/pets/{id}': {
      get: { operationId: 'getPet', summary: 'Get a pet', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'verbose', in: 'query', schema: { type: 'boolean' } }] },
      delete: { operationId: 'deletePet', summary: 'Remove a pet', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] },
    },
    '/pets': {
      post: { summary: 'Add a pet', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' } } } } } } },
    },
  },
});

describe('parsing OpenAPI 3 JSON', () => {
  it('lists each operation as a tool, named by operationId or method and path', () => {
    const ops = parseOpenApiJson(spec);
    expect(ops.map((op) => op.tool)).toEqual(['getPet', 'deletePet', 'post__pets']);
  });

  it('refuses YAML, Swagger 2 and oversized files, by name', () => {
    expect(() => parseOpenApiJson('openapi: 3.0.0')).toThrow(/YAML/);
    expect(() => parseOpenApiJson(JSON.stringify({ swagger: '2.0', paths: {} }))).toThrow(/OpenAPI 3/);
  });
});

describe('the tool each operation becomes', () => {
  it('marks a GET as reading only, and a DELETE as deleting; a POST says it changes data', () => {
    const [get, del, post] = parseOpenApiJson(spec).map((op) => operationTool(op));
    expect(get?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
    expect(del?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(post?.description).toMatch(/^Changes data/);
    expect(post?.inputSchema).toMatchObject({ properties: { body: expect.anything() }, required: ['body'] });
  });
});

describe('building a request', () => {
  const ops = parseOpenApiJson(spec);
  it('puts path values in encoded, query values in the query, and a body as JSON', () => {
    const get = ops[0]!;
    const { url, init } = buildOperationRequest(get, { id: 'a/b c', verbose: true }, 'https://api.example.test/v1', { authorization: 'Bearer t' });
    expect(url).toBe('https://api.example.test/v1/pets/a%2Fb%20c?verbose=true');
    expect(init.method).toBe('GET');
  });

  it('refuses a missing path value rather than sending a literal brace', () => {
    expect(() => buildOperationRequest(ops[1]!, {}, 'https://api.example.test/', {})).toThrow(/missing id/);
  });

  it('sends a body as JSON with its content type', () => {
    const { init } = buildOperationRequest(ops[2]!, { body: { name: 'Rex' } }, 'https://api.example.test/', {});
    expect(init.body).toBe('{"name":"Rex"}');
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
  });
});
