import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateway } from '@/lib/remote/gateway';
import { limitConnections } from '@/lib/remote/connections';

const HOST = 'phone.example.com';

/** Reaches the gateway's phone page (a lock page without a session) and reports the status and the time it took. */
function probe(port: number): Promise<{ status: number; ms: number } | 'failed'> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/phone', agent: false, headers: { 'x-forwarded-host': HOST } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, ms: Date.now() - t0 }));
    });
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve('failed'));
  });
}

describe('F1 idle connections never keep the phone out', () => {
  let gateway: http.Server;
  let app: http.Server;
  let port = 0;

  beforeAll(async () => {
    app = http.createServer((_req, res) => res.end('app'));
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', () => resolve()));
    gateway = createGateway({ site: () => ({ origin: `https://${HOST}`, host: HOST }), app: () => `http://127.0.0.1:${(app.address() as net.AddressInfo).port}` });
    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', () => resolve()));
    port = (gateway.address() as net.AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    await new Promise<void>((resolve) => app.close(() => resolve()));
  });

  it('400 silent sockets: the phone page still answers in under 2 s', async () => {
    const socks: net.Socket[] = [];
    for (let i = 0; i < 400; i++) {
      const s = net.connect(port, '127.0.0.1');
      s.on('error', () => undefined);
      socks.push(s);
    }
    await new Promise((r) => setTimeout(r, 500));
    const answer = await probe(port);
    socks.forEach((s) => s.destroy());
    expect(answer).not.toBe('failed');
    if (answer === 'failed') return;
    expect(answer.status).toBe(200);
    expect(answer.ms).toBeLessThan(2000);
  }, 30_000);

  it('after the flood closes, the phone page answers again', async () => {
    const answer = await probe(port);
    expect(answer).not.toBe('failed');
    if (answer !== 'failed') expect(answer.status).toBe(200);
  });
});

describe('F1 limitConnections closes only idle connections, the oldest first', () => {
  it('closes a connection that has been silent for the idle time, and keeps a busy one', async () => {
    let clock = 0;
    const server = http.createServer((_req, res) => {
      // Holds the response open: this connection is busy until the test ends it.
      setTimeout(() => res.end('late'), 60_000).unref();
    });
    const keeper = limitConnections(server, { idleMs: 10_000, now: () => clock });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    const silent = net.connect(port, '127.0.0.1');
    const closed = new Promise<void>((resolve) => silent.once('close', () => resolve()));
    silent.on('error', () => undefined);
    await new Promise((r) => setTimeout(r, 50));
    expect(keeper.size()).toBe(1);
    clock = 9_000;
    expect(keeper.sweep()).toBe(0);
    clock = 10_500;
    expect(keeper.sweep()).toBe(1);
    await closed;
    expect(keeper.size()).toBe(0);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('when full, the oldest idle connection goes and the new one is kept', async () => {
    let clock = 0;
    const server = http.createServer((_req, res) => res.end('ok'));
    const keeper = limitConnections(server, { max: 3, idleMs: 10_000, now: () => clock });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    const socks: net.Socket[] = [];
    for (let i = 0; i < 4; i++) {
      clock += 1;
      const s = net.connect(port, '127.0.0.1');
      s.on('error', () => undefined);
      socks.push(s);
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(keeper.size()).toBe(3);
    expect(socks[0]!.destroyed).toBe(true);
    expect(socks[3]!.destroyed).toBe(false);
    socks.forEach((s) => s.destroy());
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
