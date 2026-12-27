import { describe, expect, it } from 'vitest';
import { readOpenApiListing } from '../mcp/openapiSource';
import { createPinnedFetch } from '../mcp/ssrf';

// J: an OpenAPI address is read through the remote-server address guard, lists its operations, and says when its base address differs.

const doc = {
  openapi: '3.0.3',
  info: { title: 'Pets' },
  servers: [{ url: 'https://api.pets.test/v1' }],
  paths: {
    '/pets': { get: { operationId: 'listPets', summary: 'List' }, post: { operationId: 'addPet', summary: 'Add' } },
  },
};

const served = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('reading an OpenAPI address', () => {
  it('lists the operations, marks the ones that change data, and takes the title', async () => {
    const listing = await readOpenApiListing('https://specs.pets.test/openapi.json', served(doc) as never);
    expect(listing.title).toBe('Pets');
    expect(listing.operations).toEqual([
      { tool: 'listPets', method: 'get', path: '/pets', summary: 'List', changes: false },
      { tool: 'addPet', method: 'post', path: '/pets', summary: 'Add', changes: true },
    ]);
  });

  it('says when the base address is on another host, so the person confirms it', async () => {
    const listing = await readOpenApiListing('https://specs.pets.test/openapi.json', served(doc) as never);
    expect(listing.documentBase).toBe('https://api.pets.test/v1');
    expect(listing.baseNeedsConfirmation).toBe(true);
    const same = await readOpenApiListing('https://specs.pets.test/openapi.json', served({ ...doc, servers: [{ url: '/v1' }] }) as never);
    expect(same.baseNeedsConfirmation).toBe(false);
  });

  it('refuses plain http, credentials, and a YAML document with a plain reason', async () => {
    await expect(readOpenApiListing('http://specs.pets.test/o.json', served(doc) as never)).rejects.toMatchObject({ code: 'mcp_openapi_address' });
    await expect(readOpenApiListing('https://u:p@specs.pets.test/o.json', served(doc) as never)).rejects.toMatchObject({ code: 'mcp_openapi_address' });
    await expect(readOpenApiListing('https://specs.pets.test/o.yaml', (async () => new Response('openapi: 3.0.0')) as never)).rejects.toThrow(/JSON/);
  });

  it('a private address is refused by the same guard as a remote server', async () => {
    const guarded = createPinnedFetch({ lookup: async () => [{ address: '10.0.0.5', family: 4 }] });
    await expect(readOpenApiListing('https://internal.test/openapi.json', guarded)).rejects.toMatchObject({ code: 'mcp_openapi_fetch' });
  });
});
