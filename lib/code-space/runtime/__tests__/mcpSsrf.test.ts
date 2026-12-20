import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { isPublicAddress, createPinnedFetch } from '../mcp/ssrf';

// MCP audit F13: remote MCP servers may not be reached on private, local, link-local or reserved addresses, and a
// connection goes to the address that was checked. Each case names the address it covers.

describe('isPublicAddress (F13)', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    '::ffff:10.0.0.1',
    '::ffff:127.0.0.1',
    '2001:db8::1',
    '64:ff9b::7f00:1',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111', '172.32.0.1'])('accepts %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it('refuses a name that is not an address', () => {
    expect(isPublicAddress('localhost')).toBe(false);
  });
});

describe('createPinnedFetch (F13)', () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  });

  it('refuses plain http in production, without any lookup', async () => {
    const fetchFn = createPinnedFetch({ lookup: async () => [{ address: '93.184.216.34', family: 4 }] });
    await expect(fetchFn('http://mcp.example/mcp')).rejects.toMatchObject({ code: 'mcp_scheme_denied' });
  });

  it('refuses a host whose answer is a private address', async () => {
    const fetchFn = createPinnedFetch({ lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    await expect(fetchFn('https://mcp.example/mcp')).rejects.toMatchObject({ code: 'mcp_address_denied' });
  });

  it('refuses when any one of several answers is private', async () => {
    const fetchFn = createPinnedFetch({
      lookup: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ],
    });
    await expect(fetchFn('https://mcp.example/mcp')).rejects.toMatchObject({ code: 'mcp_address_denied' });
  });

  it('refuses a literal private address in the URL', async () => {
    const fetchFn = createPinnedFetch();
    await expect(fetchFn('https://169.254.169.254/latest/meta-data')).rejects.toMatchObject({ code: 'mcp_address_denied' });
  });

  it('connects to the checked address, and does not follow a redirect to a private host', async () => {
    let calls = 0;
    server = createServer((request, response) => {
      calls += 1;
      if (request.url === '/') {
        response.writeHead(302, { location: 'http://10.0.0.1/secret' });
        response.end();
        return;
      }
      response.writeHead(200);
      response.end('reached');
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    // The lookup answers the test server's loopback address, which the test allows; the connection is pinned to it.
    const pinned = createPinnedFetch({
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      testing: { allowHttp: true, allowAddress: (address) => address === '127.0.0.1' },
    });
    const response = await pinned(`http://mcp.example:${port}/`);
    expect(response.status).toBe(302);
    expect(calls).toBe(1);
  });
});

describe('IPv4-compatible and site-local IPv6 addresses are not public (QA pass 3 X-11)', () => {
  it.each(['::a9fe:a9fe', '::127.0.0.1', '::7f00:1', '::a00:1', 'fec0::1', 'feff:ffff::1'])('%s is refused', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it('a real public IPv6 address and the neighbours of those ranges are still allowed', () => {
    expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
    expect(isPublicAddress('2001:4860:4860::8888')).toBe(true);
    // The first address past ::/96 and just outside fec0::/10 (fec0 to feff is the /10; 2000:: is global unicast).
    expect(isPublicAddress('0:1::1')).toBe(true);
    expect(isPublicAddress('fe00::1')).toBe(true);
  });
});

